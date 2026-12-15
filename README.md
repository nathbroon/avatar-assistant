# Avatar Assistant

A free personal assistant that appears as a 3D person, listens to you and talks back. Everything runs in your browser on GitHub Pages, with no server.

**Live:** https://nathbroon.github.io/avatar-assistant/

## How it works

| Part | What it uses | Cost |
|---|---|---|
| Face | [TalkingHead](https://github.com/met4citizen/TalkingHead) (three.js), with lip-sync, blinking, moods and gestures | Free |
| Voice | [HeadTTS](https://github.com/met4citizen/HeadTTS) running the Kokoro neural voice in the browser (WebGPU, or WASM as a fallback), or the device's own system voice | Free |
| Ears | The browser's Web Speech API | Free |
| Brain | Google Gemini API on the free tier, using your own key | Free |

## Setup

1. Get a free API key at https://aistudio.google.com/apikey.
2. Open the app, tap **Start**, and paste the key into Settings (the gear icon).
3. Tap the mic and talk. The headphones button turns on hands-free mode, where it listens again after every reply.

The key, the conversation and what the assistant has learned about you are kept only in this browser's local storage. The app sends them nowhere except to the Gemini API. On the free tier, Google may use those conversations to improve its products.

## Memory

When you tell it something lasting ("remember I'm vegetarian"), it saves that under **Settings → What it knows about you**. You can edit or clear that text whenever you like.

## Credits and licences

- TalkingHead and HeadTTS © Mika Suominen, MIT licence (copies are in `vendor/`).
- Kokoro-82M voice model, Apache 2.0.
- Avatars come from the TalkingHead project. "Isla" (`brunette.glb`) was made with Ready Player Me (CC BY-NC 4.0), "Freya" (`avaturn.glb`) with Avaturn, and "Leo" (`avatarsdk.glb`) with AvatarSDK. All three are for **non-commercial use only**.
