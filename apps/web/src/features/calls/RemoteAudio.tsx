import { useCallback, useEffect, useRef, useState } from 'react';

export function useRemoteAudio(stream: MediaStream | null, volume: number, presentation?: boolean) {
  const ref = useRef<HTMLAudioElement>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  const play = useCallback(async () => {
    const audio = ref.current;
    if (!audio || !stream?.getAudioTracks().length) return;
    try {
      await audio.play();
      if (audio.srcObject === stream) setNeedsGesture(false);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError' && audio.srcObject === stream) setNeedsGesture(true);
    }
  }, [stream]);

  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    audio.srcObject = stream;
    setNeedsGesture(false);
    if (!stream) return;
    const attach = (track: MediaStreamTrack) => {
      if (track.kind === 'audio') track.addEventListener('unmute', play);
    };
    const detach = (track: MediaStreamTrack) => track.removeEventListener('unmute', play);
    const onTrack = (event: MediaStreamTrackEvent) => {
      attach(event.track);
      void play();
    };
    const onRemove = (event: MediaStreamTrackEvent) => detach(event.track);
    stream.getAudioTracks().forEach(attach);
    stream.addEventListener('addtrack', onTrack);
    stream.addEventListener('removetrack', onRemove);
    void play();
    return () => {
      stream.getAudioTracks().forEach(detach);
      stream.removeEventListener('addtrack', onTrack);
      stream.removeEventListener('removetrack', onRemove);
      if (audio.srcObject === stream) audio.srcObject = null;
    };
  }, [play, stream, presentation]);

  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume, presentation]);

  return { ref, needsGesture, play };
}
