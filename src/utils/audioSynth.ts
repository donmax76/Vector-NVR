// Lightweight Web Audio API synthesizer for camera ambient sound, talkback tone, and motion alarm chimes

class NvrAudioEngine {
  private ctx: AudioContext | null = null;
  private ambientNodes = new Map<string, { gain: GainNode; stop: () => void }>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setCameraAudio(cameraId: string, unmuted: boolean, volumePercent: number) {
    const existing = this.ambientNodes.get(cameraId);
    if (!unmuted || volumePercent <= 0) {
      if (existing) {
        existing.stop();
        this.ambientNodes.delete(cameraId);
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    const targetGain = Math.max(0.002, Math.min(0.04, (volumePercent / 100) * 0.035));

    if (existing) {
      existing.gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.08);
      return;
    }

    // Generate soft filtered room/outdoor microphone ambience
    const bufferSize = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.02 * white) / 1.02;
      lastOut = data[i];
      data[i] *= 1.8;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 320;
    filter.Q.value = 0.8;

    const gain = ctx.createGain();
    gain.gain.value = targetGain;

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start();

    this.ambientNodes.set(cameraId, {
      gain,
      stop: () => {
        try {
          noise.stop();
          noise.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      },
    });
  }

  playAlarmChime() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(660, now + 0.12);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.29);
  }

  playTalkbackCue(active: boolean) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(active ? 540 : 420, now);
    osc.frequency.exponentialRampToValueAtTime(active ? 760 : 320, now + 0.09);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  stopAll() {
    for (const node of this.ambientNodes.values()) {
      node.stop();
    }
    this.ambientNodes.clear();
  }
}

export const nvrAudio = new NvrAudioEngine();
