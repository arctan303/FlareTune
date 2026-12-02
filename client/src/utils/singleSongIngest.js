import { catalogSongBody } from './catalogSongDraft.js';

export async function saveSingleSong({ audioFile, coverFile, draft, uploaded, uploadMedia, createSong,
  replaceTarget = null, updateSong, onUploaded, onStage, onProgress = () => {} }) {
  let next = { ...uploaded };
  if (next.audio?.file !== audioFile) {
    onStage('正在上传音频…');
    next.audio = { file: audioFile, path: (await uploadMedia('audio', audioFile,
      (loaded, total) => onProgress('audio', loaded, total))).path };
    onUploaded(next);
  }
  if (coverFile && next.cover?.file !== coverFile) {
    onStage('正在上传封面…');
    next.cover = { file: coverFile, path: (await uploadMedia('cover', coverFile,
      (loaded, total) => onProgress('cover', loaded, total))).path };
    onUploaded(next);
  }
  onStage('正在保存歌曲信息…');
  const body = catalogSongBody({
    ...draft,
    audio_url: next.audio.path,
    cover_url: coverFile ? next.cover?.path || '' : replaceTarget?.cover_url || '',
  }, !replaceTarget);
  if (replaceTarget) {
    if (!updateSong) throw new Error('缺少歌曲替换接口。');
    await updateSong(replaceTarget.id, { ...body, audio_url: next.audio.path,
      expectedVersion: replaceTarget.version });
  } else await createSong(body);
  return next;
}
