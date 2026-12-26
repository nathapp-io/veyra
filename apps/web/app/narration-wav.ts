/** Convert a continuous mono FLAC into the 48 kHz PCM format used for a supplied soundtrack. */
export async function narrationWav(recording: ArrayBuffer, name: string): Promise<File> {
  const context = new OfflineAudioContext(1, 1, 48000);
  const decoded = await context.decodeAudioData(recording);
  if (decoded.numberOfChannels !== 1 || !decoded.length || 44 + 2 * decoded.length > 10 * 1024 * 1024) {
    throw Error("Unsupported narration length or channels");
  }
  const samples = decoded.getChannelData(0);
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const header = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  header(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  header(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  header(36, "data");
  view.setUint32(40, bytes.byteLength - 44, true);
  samples.forEach((sample, i) => {
    const value = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
    view.setInt16(44 + i * 2, value, true);
  });
  return new File([bytes], name, { type: "audio/wav" });
}
