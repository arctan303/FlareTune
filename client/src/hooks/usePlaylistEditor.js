import { t } from '../i18n/index.js';
import React from 'react';
import { accountPlaylistsStore } from '../accountPlaylists.js';
import { showToast } from '../store/useUIStore.js';

export default function usePlaylistEditor({ playlist, playlistInfo, playlistSongs, onClose }) {
    const [isEditing, setIsEditing] = React.useState(false);
    const [draftName, setDraftName] = React.useState('');
    const [draftDescription, setDraftDescription] = React.useState('');
    const [draftSongs, setDraftSongs] = React.useState([]);
    const [isSaving, setIsSaving] = React.useState(false);
    const [errorMsg, setErrorMsg] = React.useState('');
    const editBaseRef = React.useRef(null);
    const resetEditor = React.useCallback(() => {
        editBaseRef.current = null;
        setIsEditing(false);
        setDraftName('');
        setDraftDescription('');
        setDraftSongs([]);
        setErrorMsg('');
    }, []);

    React.useEffect(() => {
        resetEditor();
    }, [playlist?.id, resetEditor]);

    const handleStartEdit = React.useCallback(() => {
        if (!playlist?.id || playlist.kind !== 'regular') return;
        if (Number.isInteger(playlist.songCount) && playlist.songCount !== playlistSongs.length) {
            showToast(t('歌单已在其他页面更新，请重试'));
            return;
        }
        const name = playlist?.name || '';
        const description = playlistInfo?.description || playlist?.description || '';
        editBaseRef.current = { id: playlist.id, revision: playlist.revision, name: name.trim(),
            description: description.trim(), songIds: playlistSongs.map(song => String(song.id)) };
        setIsEditing(true);
        setDraftName(name);
        setDraftDescription(description);
        setDraftSongs([...playlistSongs]);
        setErrorMsg('');
    }, [playlist, playlistInfo, playlistSongs]);

    const handleCancelEdit = React.useCallback(() => {
        if (!isSaving) resetEditor();
    }, [isSaving, resetEditor]);

    React.useEffect(() => {
        if (!isEditing) return undefined;
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') handleCancelEdit();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handleCancelEdit, isEditing]);
    const removeSongFromDraft = React.useCallback((songId) => {
        setDraftSongs((current) => current.filter((song) => String(song.id) !== String(songId)));
    }, []);

    const handleSaveAll = React.useCallback(async () => {
        const base = editBaseRef.current;
        if (isSaving || !base || base.id !== playlist.id) return;
        const trimmedName = draftName.trim();
        if (!trimmedName || Array.from(trimmedName).length > 40) {
            setErrorMsg('歌单名称需为 1 到 40 个字符。');
            return;
        }
        if (Array.from(draftDescription.trim()).length > 300) {
            setErrorMsg('歌单简介不能超过 300 个字符。');
            return;
        }

        setIsSaving(true);
        setErrorMsg('');
        try {
            const description = draftDescription.trim();
            const metadataChanged = trimmedName !== base.name || description !== base.description;
            const draftSongIds = draftSongs.map((song) => String(song.id));
            const songsChanged = base.songIds.length !== draftSongIds.length;

            if (!metadataChanged && !songsChanged) {
                setIsEditing(false);
                return;
            }
            const store = accountPlaylistsStore.getState();
            const edits = metadataChanged ? { name: trimmedName, description } : {};
            if (songsChanged) {
                await store.replaceSongs(base.id, draftSongIds, base.revision, edits);
            } else {
                await store.updatePlaylist(base.id, { ...edits, expectedRevision: base.revision });
            }
            showToast(t("歌单修改已保存"));
            setIsEditing(false);
        } catch (error) {
            if (error?.status === 409) {
                await accountPlaylistsStore.getState().loadDetail(base.id).catch(() => {});
                setErrorMsg('歌单已在其他页面更新，请退出后重新编辑。');
            } else if (error?.code === 'EXTERNAL_TRACK_BATCH_LIMIT') {
                setErrorMsg(t('每次最多添加 6 首尚未保存的外部歌曲。'));
            } else setErrorMsg(error?.message || '保存失败');
        } finally {
            setIsSaving(false);
        }
    }, [draftDescription, draftName, draftSongs, isSaving, playlist]);

    const handleDeletePlaylist = React.useCallback(async () => {
        if (!window.confirm(t("确认删除歌单《{p0}》？删除后不可恢复。", { p0: (playlist?.name) }))) return;
        setIsSaving(true);
        try {
            await accountPlaylistsStore.getState().deletePlaylist(playlist.id, playlist.revision);
            showToast(t("已删除歌单《{p0}》", { p0: (playlist.name) }));
            onClose();
        } catch (error) {
            showToast(error?.status === 409 ? '歌单已在其他页面更新，请重试' : (error?.message || '删除失败'));
            setIsSaving(false);
        }
    }, [onClose, playlist]);

    return {
        isEditing,
        draftName,
        setDraftName,
        draftDescription,
        setDraftDescription,
        draftSongs,
        isSaving,
        errorMsg,
        handleStartEdit,
        handleCancelEdit,
        handleSaveAll,
        handleDeletePlaylist,
        removeSongFromDraft,
    };
}
