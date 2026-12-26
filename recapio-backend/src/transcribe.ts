export interface Transcriber {
  transcribe(audio: Uint8Array, language?: string): Promise<string>;
}

export class TranscribeError extends Error {
  constructor(
    public readonly status: 429 | 503,
    message: string,
  ) {
    super(message);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export class WorkersAiTranscriber implements Transcriber {
  constructor(
    private readonly ai: Ai,
    private readonly model: string,
    private readonly language?: string,
  ) {}

  async transcribe(audio: Uint8Array, language?: string): Promise<string> {
    try {
      const input: { audio: string; language?: string } = { audio: bytesToBase64(audio) };
      const lang = language ?? this.language;
      if (lang && lang !== "auto") input.language = lang;
      const result = (await this.ai.run(this.model as keyof AiModels, input)) as { text?: string };
      return (result?.text ?? "").trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isQuota = /429|quota|rate.?limit/i.test(msg);
      throw new TranscribeError(isQuota ? 429 : 503, msg);
    }
  }
}
