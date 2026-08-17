# Chat Animator

Chat Animator is a Windows-first Electron app that turns local computer or microphone audio into a responsive layered avatar. Audio analysis happens locally with Web Audio; the app does not transcribe speech or call a cloud service. Creating a new avatar is an optional online operation that uses OpenAI's image-generation API.

## Run the app

Install Node.js 22.12 or newer, then run:

```powershell
npm install
npm start
```

Choose **System / shared app audio**, select the exact screen or app window to listen to, and click **Start listening**. The capture target must be playing audio. If Windows cannot expose its audio, switch to **Default audio input fallback** and use a microphone, Stereo Mix, or a configured virtual audio cable.

The main window is the playback view: Sensitivity, Smoothing, and Articulation save automatically as you adjust them. Facial placement, per-state sizing, and sprite cleanup are handled in Avatar Studio and saved with the active avatar. Personal settings are stored at `%APPDATA%\ChatAnimator\facial-fit.json`; the repository's `facial-fit.json` remains the clean default for a fresh installation.

Each avatar also keeps its own feature positions and overall scale. Switching avatars therefore does not overwrite the carefully tuned geometry of another avatar. Audio-response controls remain shared so your preferred articulation settings carry across avatars.

For Windows system/app audio, the response controls are intentionally independent:

- **Sensitivity** (`0.25×–6×`) adjusts audio gain before animation.
- **Smoothing** (`0–0.98`) ranges from immediate response to a fluid, slower release while preserving syllable attack.
- **Articulation** (`0.5×–2.5×`) changes how subtle or emphatic the mouth shapes are without changing the level meter.

Loopback capture uses a tiny digital-silence gate and does not perform microphone-style noise calibration. Microphone fallback keeps a short, conservative background-level calibration.

## Create an avatar from a reference

Click **Open Avatar Studio** in the main window. Avatar creation opens in its own resizable workspace with three focused tabs: **Create**, **Refine**, and **Library**. Then:

1. Enter an OpenAI API key and choose **Save securely**.
2. Pick a JPEG, PNG, or WebP reference image.
3. Give the avatar a name, choose a quality level, and select **Generate avatar**.
4. The Studio moves to **Refine**, where you can review the suggested eye, eyebrow, and mouth regions without crowding the main animation controls.
5. Use **Map state box** to drag a crop, draw a replacement box, or enter exact coordinates. Switch to **Soft delete brush** to fade away unwanted labels, borders, or fragments, or use **Soft reveal brush** to gently restore pixels from the retained source sheet. Brush size and edge feathering are adjustable, with undo and unsaved-brush reset controls. Saving bakes final transparent PNG sprite sheets for playback while retaining source sheets for later reveal edits.
6. In the live avatar preview, select a facial state and drag its outlined layer into place. Resize it with the size slider or the mouse wheel over the preview. Position and magnification are saved independently for every eye, eyebrow, and mouth state.
7. Choose **Save mapping & use avatar** when the facial states line up correctly. If every suggestion is already good, **Use suggested mapping** accepts the draft immediately.

The app uses `gpt-image-2`, OpenAI's recommended production image model for new image-generation and editing builds. The generated base is an overlay-ready portrait with a complete, permanent nose; only the eyebrows, eyes, and mouth are omitted from the base and supplied as animated sprite sheets. It requests generation sizes at OpenAI's recommended upper reliability boundary and then normalizes them to the avatar's final asset dimensions locally. The reference image is sent only as visual guidance. Its pixels and background are not extracted or copied into the installed avatar, and the original reference file is not saved in the avatar package. The in-memory reference is cleared when the generation attempt finishes or is cancelled.

The API key stays in Electron's encrypted secure storage when supported by Windows. It is never exposed back to the page after saving. `OPENAI_API_KEY` may be used instead for development; an environment-provided key is not copied into application storage.

Generated avatars are installed under `%APPDATA%\ChatAnimator\avatars\`. Generation is staged and validated first, so a failed or cancelled attempt leaves the current avatar untouched. The complete generated sprite sheets are preserved for review. Automatic crop detection supplies a starting point; unexpected borders, labels, or uncertain state detection are shown as mapping warnings instead of repeatedly discarding an otherwise useful image. Because GPT Image 2 does not currently return transparent backgrounds, the feature sheets use a temporary green matte. Local edge recovery removes that matte, restores partially covered feature colors, and de-spills green from feathered edges before the sprites reach the preview. Saving bakes soft-delete and reveal edits into final transparent sprite PNGs, retains a clean editable source sheet, writes the reviewed crop and layer layout to the avatar's `avatar.json`, and rebuilds its preview.

The generation panel shows separate live states for the base portrait, eyes, eyebrows, mouth, and final package, along with elapsed time and an activity history. A genuinely unusable asset, such as one whose background cannot be separated, is regenerated with a correction prompt while accepted assets are kept. One automatic repair is the default, with zero or two available as cost-control choices. Temporary API and rate-limit failures use explicit delayed retries, while moderation and user-correctable API failures are not blindly resubmitted. Every regenerated image is a separate billable Image API request. Manual mapping does not make another API request.

## Quality checks

```powershell
npm test
npm run check
npm run smoke:main
npm run smoke
```

- `test` covers settings validation, persistence ordering, avatar changes, expression selection, secure key storage, image processing, and the mocked generation pipeline.
- `check` validates JavaScript syntax, JSON, referenced files, asset dimensions, and sprite crop bounds.
- `smoke:main` opens the real hardened preload bridge invisibly and verifies settings, capture-target discovery, generation feedback, and Sprite Mapping Studio.
- `smoke` renders every avatar state and writes visual checks to `artifacts/`.

## Replace or rebuild an avatar

Install the new raw avatar package under `avatar/`, including its raw `avatar.json`, then run:

```powershell
npm run optimize-avatar
npm run check
npm run smoke
```

The optimizer captures the newly installed raw manifest as `avatar/avatar-source.json`, rebuilds display-sized premultiplied-alpha sprite sheets, and updates `avatar/avatar.json` atomically. It records the source avatar identity and hash so a future rebuild cannot silently use stale source coordinates. Use `--target-width` only when a different physical render size is required:

```powershell
python scripts\optimize-sprite-edges.py --target-width 2200
```

The optimizer also creates `avatar/avatar-data.js`. This synchronized fallback lets the avatar render when `index.html` is opened directly in a browser, where browsers normally block local JSON requests. Desktop audio capture and saved settings still require the Electron app.

## Project layout

- `main.js` — secure Electron main and Avatar Studio windows, capture-source selection, and settings storage.
- `creator.html` and `studio.css` — dedicated Create, Refine, and Library workspace.
- `main/avatar-generation-service.js` — OpenAI generation orchestration and staged avatar installation.
- `main/avatar-image-processor.js` — reference normalization, local chroma removal, crop detection, and previews.
- `main/avatar-library.js` and `main/credential-store.js` — generated-avatar storage and encrypted API-key persistence.
- `preload.js` — narrow renderer-to-main bridge.
- `src/app.js` — UI and capture lifecycle orchestration.
- `src/avatar-generator-view.js` — reference, generation, progress, preview, and avatar-library controls.
- `src/avatar-studio-app.js` — Studio tab navigation and cross-window activation lifecycle.
- `src/sprite-mapper.js` — full-sheet crop mapping, feathered sprite cleanup, and draggable/scalable live feature layout.
- `src/avatar-renderer.js` — validated manifest loading and sprite rendering.
- `src/audio-analyzer.js` — reusable Web Audio analysis buffers and noise calibration.
- `src/expression-controller.js` — mouth selection and cancellable ambient expressions.
- `src/fit-store.js` and `shared/fit-schema.js` — normalized, versioned facial-fit persistence.
- `scripts/` — repeatable asset and smoke-test tooling.
- `tests/` — fast logic tests.

The Electron renderer uses context isolation, sandboxing, a restrictive content security policy, validated IPC inputs, blocked navigation/popups, and an explicit capture target rather than silently selecting the first screen.
