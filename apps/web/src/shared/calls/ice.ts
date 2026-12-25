/** Серверы STUN/TURN: учётные данные TURN временные, поэтому берём свежие не реже раза в 10 минут. */
import { api } from '../api/client';

let ice: { servers: RTCIceServer[]; at: number } | null = null;

export async function getIce(): Promise<RTCIceServer[]> {
  if (!ice || Date.now() - ice.at > 10 * 60_000) {
    ice = { servers: (await api.get<{ iceServers: RTCIceServer[] }>('/calls/config')).iceServers, at: Date.now() };
  }
  return ice.servers;
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
}
