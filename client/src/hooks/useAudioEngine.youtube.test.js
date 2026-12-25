import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';
import { usePlayStatsStore, resetStats, resetSyncBackoff } from '../store/playStatsTestSupport.js';
import { createListeningClock, createListeningSession } from '../store/listeningSession.js';

function engine(song,duration=200) {
  const audio={currentTime:0,duration,paused:false,playbackRate:1};
  const recorded=[];
  const account={authenticated:true,user:{accountId:'A'}};
  const state={currentSong:song,duration,shouldAutoPlay:false,lyrics:[],lyricSyncMode:'none',currentLyricIndex:0,
    listeningSession:createListeningSession(),
    setProgress(){},setIsBuffering(){},setIsPlaying(){},setShouldAutoPlay(){},playNext(){},tryPlay(){}};
  const player=selector=>selector(state);player.getState=()=>state;player.subscribe=()=>()=>{};
  const admission={admitted:[],anchors:0,samples:0,seeks:0,ended:0,triggerSample:false,triggerSeek:false,triggerEnded:false};
  const admissionClock={reset(){},anchor(){admission.anchors++;},
    sample(){admission.samples++;return admission.triggerSample;},
    seek(){admission.seeks++;return admission.triggerSeek;},
    ended(){admission.ended++;return admission.triggerEnded;}};
  const fixture=createBackgroundModuleHarness({file:new URL('./useAudioEngine.js',import.meta.url),exportName:'useAudioEngine',
    modules:{
      '../services/trackAdmission.js':{createTrackAdmissionClock:()=>admissionClock,
        requestTrackAdmission:song=>{admission.admitted.push(song?.id);return Promise.resolve();}},
      '../i18n/index.js':{t:value=>value},'zustand/react/shallow':{useShallow:value=>value},
      '../store/usePlayerStore.js':{usePlayerStore:player},
      '../store/usePlayStatsStore.js':{usePlayStatsStore},
      '../store/listeningSession.js':{createListeningClock},
      '../store/usePlayHistoryStore.js':{usePlayHistoryStore:{getState:()=>({recordQualifiedPlay(...args){recorded.push(args);}})}},
      '../store/useUIStore.js':{useUIStore:{getState:()=>({authSession:account})},showToast(){}},
      '../components/fullscreen/audioAnalyserResource.js':{invalidateAudioAnalyser(){},markAudioAnalyserPlaying(){}},
      '../services/lyricPlaybackClock.js':{lyricPlaybackClock:{attach(){},detach(){},sample(){},subscribe:()=>()=>{}}},
      '../store/useSleepTimerStore.js':{useSleepTimerStore:{getState:()=>({consumeEndOfTrack:()=>false})}},
      '../store/usePlaybackCheckpointStore.js':{usePlaybackCheckpointStore:{getState:()=>({syncCurrentPlayback:async()=>false,consumePendingSeek:()=>null})}},
      './useMediaSession.js':{syncMediaSessionPositionState:()=>false},
    },globals:{navigator:{},HTMLMediaElement:{HAVE_CURRENT_DATA:2},setTimeout,clearTimeout},
  });
  const props={audioRef:{current:audio},claimPlayback(){},persistPosition(){},persistPositionThrottled(){},persistSeekPosition(){},restorePosition(){}};
  const {audioHandlers}=fixture.render(props);
  return {...fixture,audio,state,audioHandlers,recorded,account,admission,
    tick(time){audio.currentTime=time;audioHandlers.onTimeUpdate();}};
}

test('YT playback counts only qualified listening, ignoring seeks/paused progress and preserving one event per play', () => {
  resetStats({ownerSubject:'A',identityReady:true});
  const song={id:'yt:QBtVFL0Qefs',source:'youtube',title:'YT',audio_url:'/media/youtube/audio/QBtVFL0Qefs'};
  const fixture=engine(song);
  try {
    fixture.tick(0);fixture.tick(120);fixture.tick(0);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length,0,'seeking is not listening');
    fixture.audio.paused=true;for(let second=1;second<=20;second++)fixture.tick(second);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length,0,'paused time is not listening');
    fixture.audio.paused=false;for(let second=21;second<50;second++)fixture.tick(second);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length,0,'less than thirty seconds does not qualify');
    fixture.tick(50);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length,1);
    assert.equal(usePlayStatsStore.getState().pendingQueue[0].song_id,song.id);
    for(let second=51;second<=70;second++)fixture.tick(second);
    assert.equal(usePlayStatsStore.getState().pendingQueue.length,1);
  }finally{fixture.unmount();resetSyncBackoff();}
});

test('play and seek events cannot manufacture history or restart a qualified play', () => {
  resetStats({ ownerSubject:'A', identityReady:true });
  const song = { id:'track', title:'Song', audio_url:'/media/song.mp3' };
  const fixture = engine(song);
  const { state, audioHandlers, audio, recorded, tick } = fixture;
  const origin = { kind:'playlist', id:'small' };
  try {
    state.listeningSession.begin(song, { list:[song], origin });
    audioHandlers.onPlay();
    audioHandlers.onPlaying({ currentTarget:audio });
    for (let n=1;n<=15;n++) tick(n);
    audio.currentTime += 1;
    audioHandlers.onSeeking({ currentTarget:audio });
    audioHandlers.onSeeked({ currentTarget:audio });
    for (let n=17;n<=30;n++) tick(n);
    assert.equal(recorded.length, 0);
    tick(31);
    const receipt = usePlayStatsStore.getState().pendingQueue[0];
    assert.deepEqual(recorded, [['A', receipt, song, origin]]);
    assert.deepEqual([receipt.mode, receipt.originKind, receipt.originId], ['manual','playlist','small']);
    tick(10);
    for (let n=11;n<=60;n++) tick(n);
    assert.equal(recorded.length, 1);
    state.listeningSession.begin(song, { repeat:true });
    for (let n=0;n<=30;n++) tick(n);
    assert.equal(recorded.length, 2);
    assert.equal(recorded[1][1].mode, 'repeat');
    assert.notEqual(recorded[1][1].event_id, receipt.event_id);
  } finally { fixture.unmount(); resetSyncBackoff(); }
});

for(const song of [{id:'local-short',audio_url:'/media/audio/local.mp3'},
  {id:'yt:4D7u5KF7SP8',source:'youtube',audio_url:'/media/youtube/audio/4D7u5KF7SP8'}]) {
  test(`${song.id} retains the short-track half-duration qualification`,()=>{
    resetStats({ownerSubject:'A',identityReady:true});const fixture=engine(song,40);
    try {
      for(let second=0;second<20;second++)fixture.tick(second);
      assert.equal(usePlayStatsStore.getState().pendingQueue.length,0);
      fixture.tick(20);assert.equal(usePlayStatsStore.getState().pendingQueue.length,1);
    }finally{fixture.unmount();resetSyncBackoff();}
  });
}

test('external playback requests one background admission on time update, seeked and ended events', () => {
  resetStats({ownerSubject:'A',identityReady:true});
  const song={id:'trk_youtube_aBcDefGhijk',source:'youtube',title:'External',audio_url:'/media/youtube/audio/aBcDefGhijk'};
  const fixture=engine(song,200);
  try {
    fixture.admission.triggerSample=true;
    fixture.tick(10);
    assert.deepEqual(fixture.admission.admitted,[song.id]);
    assert.equal(fixture.admission.samples,1);
    fixture.admission.triggerSample=false;
    fixture.tick(30);
    assert.deepEqual(fixture.admission.admitted,[song.id]);
    fixture.admission.triggerSeek=true;
    fixture.audio.currentTime=12;
    fixture.audioHandlers.onSeeked({currentTarget:fixture.audio});
    assert.deepEqual(fixture.admission.admitted,[song.id,song.id]);
    fixture.admission.triggerSeek=false;
    fixture.audioHandlers.onSeeked({currentTarget:fixture.audio});
    assert.equal(fixture.admission.admitted.length,2);
    fixture.admission.triggerEnded=true;
    fixture.audioHandlers.onEnded({currentTarget:fixture.audio});
    assert.deepEqual(fixture.admission.admitted,[song.id,song.id,song.id]);
    assert.ok(fixture.admission.anchors>=1);
  } finally { fixture.unmount(); resetSyncBackoff(); }
});
