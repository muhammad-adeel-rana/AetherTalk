import { useEffect, useRef } from 'react';
import { MAX_FILE_SIZE } from '../../utils/config';
import { base64ToBuffer, bufferToBase64 } from '../../utils/crypto';
import { error, warn } from '../../utils/logger';
import { nowTime } from './chatState';

const FILE_CHUNK_SIZE = 16 * 1024;
const BUFFER_HIGH_WATER = 1024 * 1024;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function useFileTransfers({ setChats, setContacts, getPeerName, whenOpen, setMsgStatus, updateContactLastMessage }) {
    const transfersRef = useRef(new Map());
    const urlsRef = useRef(new Set());

    useEffect(() => {
        const urls = urlsRef.current;
        return () => {
            for (const url of urls) URL.revokeObjectURL(url);
            urls.clear();
        };
    }, []);

    const createFileUrl = file => {
        const url = URL.createObjectURL(file);
        urlsRef.current.add(url);
        return url;
    };

    const receiveFilePacket = (senderId, data) => {
        if (data.type === 'file-start') {
            const size = Number(data.fileSize);
            const total = Number(data.totalChunks);
            if (!data.fileId || !(size >= 0) || size > MAX_FILE_SIZE
                || !Number.isInteger(total) || total < 0 || total > Math.ceil(MAX_FILE_SIZE / FILE_CHUNK_SIZE) + 1) {
                warn(`Rejected file-start from ${senderId}`);
                return;
            }
            transfersRef.current.set(data.fileId, {
                from: senderId,
                chunks: new Array(total),
                receivedCount: 0,
                metadata: {
                    fileId: data.fileId,
                    fileName: String(data.fileName || 'file').slice(0, 200),
                    fileSize: size,
                    fileType: String(data.fileType || 'application/octet-stream').slice(0, 100),
                    totalChunks: total,
                    timestamp: nowTime(),
                },
            });
            return;
        }

        if (data.type === 'file-chunk') {
            const transfer = transfersRef.current.get(data.fileId);
            if (transfer && transfer.from === senderId && Number.isInteger(data.chunkIndex)
                && data.chunkIndex >= 0 && data.chunkIndex < transfer.metadata.totalChunks
                && transfer.chunks[data.chunkIndex] === undefined && typeof data.data === 'string') {
                transfer.chunks[data.chunkIndex] = data.data;
                transfer.receivedCount++;
            }
            return;
        }

        if (data.type === 'file-end') {
            const transfer = transfersRef.current.get(data.fileId);
            if (!transfer || transfer.from !== senderId) return;
            transfersRef.current.delete(data.fileId);

            const { metadata, chunks, receivedCount } = transfer;
            if (receivedCount !== metadata.totalChunks) {
                error(`File ${metadata.fileName} incomplete (${receivedCount}/${metadata.totalChunks}), discarded`);
                return;
            }
            const blob = new Blob(chunks.map(b64 => new Uint8Array(base64ToBuffer(b64))), { type: metadata.fileType });
            const fileUrl = createFileUrl(blob);
            const ts = Date.now();
            setChats(prev => ({
                ...prev,
                [senderId]: [...(prev[senderId] || []), {
                    id: metadata.fileId, sender: senderId, text: metadata.fileName, isFile: true,
                    fileUrl, fileType: metadata.fileType, fileSize: metadata.fileSize,
                    time: metadata.timestamp, ts,
                }],
            }));
            setContacts(prev => (prev.find(c => c.id === senderId) ? prev : [...prev, { id: senderId, name: getPeerName(senderId) || senderId, lastMessage: '', lastMessageTime: '' }]));
            updateContactLastMessage(senderId, `📎 ${metadata.fileName}`, metadata.timestamp, metadata.fileId);
        }
    };

    const forgetTransfersFrom = peerId => {
        for (const [id, transfer] of transfersRef.current) {
            if (transfer.from === peerId) transfersRef.current.delete(id);
        }
    };

    const sendFile = async (contact, file) => {
        const chatId = contact?.id;
        if (!chatId || !file) return;
        if (contact.isGroup) {
            alert("File sharing in groups is not supported yet.");
            return;
        }
        if (file.size > MAX_FILE_SIZE) {
            alert(`File too large. Maximum is ${Math.round(MAX_FILE_SIZE / 1024 / 1024)} MB.`);
            return;
        }

        const fileId = crypto.randomUUID();
        const totalChunks = Math.ceil(file.size / FILE_CHUNK_SIZE);
        const time = nowTime();
        const fileUrl = createFileUrl(file);
        const ts = Date.now();

        setChats(prev => ({
            ...prev,
            [chatId]: [...(prev[chatId] || []), {
                id: fileId, sender: 'me', text: file.name, isFile: true,
                fileUrl, fileType: file.type, fileSize: file.size,
                time, ts, isVerified: true, status: 'sending',
            }],
        }));
        updateContactLastMessage(chatId, `📎 ${file.name}`, time, fileId);

        try {
            // Files are direct peer-to-peer only (the server relay carries small messages)
            const conn = await whenOpen(chatId);
            if (!conn) throw new Error('peer not reachable directly');

            conn.send(JSON.stringify({
                type: 'file-start', fileId, fileName: file.name, fileSize: file.size,
                fileType: file.type, totalChunks, timestamp: time,
            }));

            for (let i = 0; i < totalChunks; i++) {
                while (conn.open && conn.dataChannel && conn.dataChannel.bufferedAmount > BUFFER_HIGH_WATER) {
                    await sleep(25);
                }
                if (!conn.open) throw new Error('connection closed mid-transfer');
                const buf = await file.slice(i * FILE_CHUNK_SIZE, (i + 1) * FILE_CHUNK_SIZE).arrayBuffer();
                conn.send(JSON.stringify({ type: 'file-chunk', fileId, chunkIndex: i, data: bufferToBase64(buf) }));
            }
            conn.send(JSON.stringify({ type: 'file-end', fileId }));
            setMsgStatus(chatId, fileId, 'sent');
        } catch (e) {
            error('File send failed:', e);
            setMsgStatus(chatId, fileId, 'failed');
        }
    };

    return { receiveFilePacket, forgetTransfersFrom, sendFile };
}
