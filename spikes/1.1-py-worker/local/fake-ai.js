// Local-only stand-in for the AI binding: checks the audio arrived intact, no Whisper.
import { WorkerEntrypoint } from "cloudflare:workers";

export default class extends WorkerEntrypoint {
  async run(model, { audio }) {
    const head = atob(audio.slice(0, 16)).slice(0, 4);
    return { text: `FAKE ${model} ${head} ${atob(audio).length} bytes` };
  }
}
