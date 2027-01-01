# Background Studio

Replace the background of any photo with any location, from an online search or your own upload.
The editor then **matches light, colour, contrast, noise, sharpness and shadows** so the subject looks
like it was photographed in the new scene, and you can fine-tune everything by hand.

![workflow](https://img.shields.io/badge/workflow-upload%20→%20AI%20cut--out%20→%20pick%20location%20→%20auto%20match%20→%20fine%20tune%20→%20export-6d8bff)

---

## Quick start (Windows)

Requirements: **Python 3.10–3.13** and **Node.js 20+** on PATH.

```powershell
.\start.bat
```

The first run creates `backend\.venv`, installs packages and downloads the default AI model (~170 MB).
Then it opens **http://localhost:5173**. Press `Ctrl+C` in the window to stop.

Single-server mode (builds the UI once and serves everything at **http://localhost:8000**):

```powershell
.\start.bat -Prod
```

### Manual start (any OS)

```bash
# terminal 1: backend (AI + photo search + image proxy)
cd backend
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python download_models.py       # optional: pre-download the default model
python -m uvicorn app.main:app --port 8000

# terminal 2: frontend (editor)
cd frontend
npm install
npm run dev                     # open http://localhost:5173
```

### Finding backgrounds

* **Search online** (left panel) searches **All sources** at once. Without any key that is the free
  photo libraries indexed by Openverse. Each search asks twice at the same time: once in the
  libraries that keep **full-resolution** photos (Wikimedia Commons, StockSnap, WordPress Photos,
  Rawpixel, Nappy) and once in everything (mostly Flickr, which Openverse only offers at 1024 px).
  Sharp pictures (**HD**, 1920 px and more) are listed first; icons, flags, maps, logos and thin
  banners are left out. Real, named places (*Minar e Pakistan*, *Faisal Mosque*) and everyday
  scenes (*beach sunset*, *modern living room*) both get many HD results.
  Each result shows where it comes from and its licence; switch the licence filter to
  *Free for commercial use & editing* if you publish commercially.
* **Your photo keeps its quality.** The finished picture used to be exactly the size of the
  background photo, so a sharp photo dropped onto a small background was shrunk with it. Now the
  picture is made larger than a small background (up to 4096 px) so the person keeps their own
  detail; only the background is scaled up, which reads as a slightly out-of-focus backdrop.
  Light wrap, shadow softness and grain follow that enlargement, so the look stays the same.
* **Search “…” on Google Images** opens Google with your words. Open the picture you like, then
  **drag it onto the canvas**, or right-click → **Copy image** and press **Ctrl+V** in the editor.
  No need to save files first. Picture links can be pasted with Ctrl+V too.
* Photos load straight into your browser when the host allows it (Wikimedia, Flickr, Pexels,
  Unsplash); other sites go through the backend's image proxy.

### Better stock photos (optional, free keys)

Openverse rate-limits anonymous use, and stock libraries have better generic scenes (beaches,
offices, interiors). Copy `backend/.env.example` to `backend/.env` and add any of:

| Service  | Get a free key                          | Variable              |
|----------|-----------------------------------------|-----------------------|
| Pexels   | https://www.pexels.com/api/             | `PEXELS_API_KEY`      |
| Unsplash | https://unsplash.com/developers         | `UNSPLASH_ACCESS_KEY` |
| Pixabay  | https://pixabay.com/api/docs/           | `PIXABAY_API_KEY`     |

Restart the backend after editing `.env`.

### Cloud AI generation (free)

*Face → full body* and *Generate this scene with AI* need a large image AI that cannot run on a
normal PC, so they use free public AI services. Users see no accounts, keys or payment options.

> **Face → full body is switched off for now**: its buttons and window are hidden. To bring it back,
> set `FACE_TO_BODY = true` in `frontend/src/features.ts` (the code and the backend route are kept).

| Task | Free service (tried in this order) | Time |
|---|---|---|
| Face → full body | [FLUX.1 Kontext](https://huggingface.co/spaces/black-forest-labs/FLUX.1-Kontext-Dev) (Hugging Face) → FLUX.2 [klein] ([Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/), if set up) → [Qwen-Image-Edit](https://huggingface.co/spaces/Qwen/Qwen-Image-Edit) | 20-90 s |
| Text → background | [FLUX.1 schnell](https://huggingface.co/spaces/black-forest-labs/FLUX.1-schnell) → FLUX.2 [klein] (Cloudflare, if set up) → [Pollinations](https://pollinations.ai) | 10-40 s |

**Daily free limits, and how to raise them (owner only, free, one time).** Without any account,
Hugging Face allows only about 2 GPU-minutes a day per computer (a few images, shared between
bodies and backgrounds); after that users see *"The free AI has reached its limit for now"*.
Add one or both free accounts to `backend/.env` (already created with empty slots). Changes work
immediately, no restart needed, and users never see the keys:

1. **Cloudflare (recommended, about 50 full-body images a day):** sign up free at
   [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) (no card) → *AI → Workers AI* →
   **Use REST API** → copy the **Account ID** and press **Create a Workers AI API Token**, then copy
   the token. Paste them after `CF_ACCOUNT_ID=` and `CF_API_TOKEN=`. The allowance (10,000 neurons)
   refills every day at 00:00 UTC (05:00 in Pakistan).
2. **Hugging Face (a few more images with the best free model):** sign up free at
   [huggingface.co](https://huggingface.co/join) → *Settings → Access Tokens* → new token of type
   **Read** → paste after `HF_TOKEN=`.

* The face is **similar, not identical**: free models keep the overall look but change small details.
* The face photo is sent to a public Hugging Face Space to be processed (the consent box says so).
* If Hugging Face is used up, backgrounds fall back to Pollinations, whose free tier adds a small
  *pollinations.ai* logo in the bottom-right corner (the app tells the user; crop it out).
* AI does not know real landmarks exactly (ask for *Faisal Mosque* and you get *a* mosque). For a
  real place, pick a real photo from the search instead.

Optional and hidden from users: if you ever want the paid [Replicate](https://replicate.com) models
(closest likeness, no daily limit, a few cents per image), add `REPLICATE_API_TOKEN=r8_...` to
`backend/.env`; the app then uses Replicate automatically.

### Camera

**Take a photo with the camera** (photo step and the face window) opens the webcam or phone camera.
The browser first asks for permission (**Allow**). There is a live preview, a 3 s / 10 s timer so you
can pose or step back, and *Retake* / *Use this photo*. Nothing is saved or sent until *Use this photo*.
The camera only works at `http://localhost:5173` (or over https). If it was blocked, click the camera
icon in the address bar → *Allow*; on Windows also check *Settings → Privacy → Camera*.

### Take photos from a video

Drop a video on the start screen (or press **Take photos from a video**) to pick photos from it:

* The video plays in the browser and is **never uploaded**. A second copy is scanned in the background:
  scene changes are found automatically and the **sharpest frame of each scene** is shown (a 2½-minute
  film with 86 shots took about 7 seconds). Long scenes are split into a few moments.
* Click a scene to show it in the player, or play and pause anywhere. ← / → move one frame, Space
  plays or pauses, **Enter** (or *Add this frame*) adds the frame; **Sharpest frame nearby** jumps to
  the least blurred frame within half a second.
* Tick frames in *Your frames*, then:
  * **Use as my photo** / **Use these N frames**: the first ticked frame becomes your photo; choose
    *Remove its background* or *Keep the whole picture* (see *How to use*). The other ticked frames
    then go into the picture **one after another**: cut each out (or keep it whole), drag it where you
    want, then press **Place it & add the next frame**. So a scene from one frame and people from
    other frames can be put together. With a scene already open the button reads **Add N frames to my
    picture**, and *From your video* reopens the same video to pick more;
  * **Use as background**: the frame becomes the new background (labelled as a frame of your video);
  * **Save frames**: one JPG, or a ZIP of all ticked frames at the video's full size;
  * **Remove backgrounds & save**: transparent PNG cut-outs of all ticked frames (one ZIP).
* Your frames stay in the window: **Back to video** (left panel) reopens it. **Delete frame** (or the
  Delete key) removes the ticked frames from the list; the small ✕ removes one.
* Photos can only be as sharp as the video: a 480p video gives 848 × 480 frames; use 1080p or 4K.
* Formats: what the browser can play: MP4 (H.264), WebM, and usually MOV from cameras. iPhone videos
  in HEVC may not open: set *Camera → Formats → Most Compatible*, or convert the video to MP4.

---

## How to use

1. **Upload your photo** (drag & drop, click, or `Ctrl+V`). The app asks what to do with it:
   * **Remove its background**: the AI cuts out the person or thing, then you pick a new background;
   * **Cut it out myself**: *you* mark what is background, so it works for anything, not only people
     (see *Select & cut by hand* below);
   * **Keep the whole picture**: the photo itself becomes the scene, and you **add people or things
     into it** (upload, camera or a video frame). Each added picture asks again:
     remove its background, *keep it as it is* (pasted whole, like a photo on a wall) or *use it as the
     background*. **Add another person or thing** fixes the current one into the picture so the next
     one can be added (Ctrl+Z undoes it).
   **Delete picture** (or the Delete key) removes the selected picture from the canvas; Ctrl+Z brings it
   back. Transparent PNGs are used as-is.
   *(When Face → full body is switched on: only have a face? **Create a full body (AI)** generates a
   full-body photo of the same person from your description, free, also from a camera photo; it
   offers itself when a photo shows only a face or upper body. Describe the pose in your own words —
   *standing*, *sitting on a bench*, *walking*; Roman Urdu such as *baitha hua* / *khara hua* works
   too — and a seated person is placed at a seated height of about 1.3 m. Its bodies are always cut
   out.)*
2. **Describe the place** in the search box, e.g. *"I want to stand in front of Minar e Pakistan at
   sunset"* (long sentences are reduced to key words automatically), then click a photo. You can also
   upload your own, drag one from Google Images, generate one with AI, use a colour, or blur the
   original photo (portrait mode).
3. **Auto-align** (on by default) stands the subject on the ground with the right size for the
   scene's perspective and matches light, colour and shadows. The yellow dashed line is the detected
   **horizon** (camera eye level): drag it if it is off. Dragging the subject up the ground makes it
   smaller only if you switch on **Resize while dragging** (otherwise dragging just moves it; hold Shift
   to move without resizing). Double-click the ground to stand the subject there at the right size.
   Drag the small **↕ horizon** tab at the left edge to correct the horizon. Fine-tune camera height
   and the subject's real height in **Layout → Ground & perspective**.
4. **Remove objects from background**: paint over people, cars, signs... (or switch the bar to the
   lasso and draw around them) and click **Remove** (or press Enter). A local AI (LaMa) fills the
   space; Ctrl+Z undoes it.
5. **Put parts of the background in front**: paint a railing, a table, grass over the shoes... and
   those parts of the background cover the subject, so it stands *behind* them.
6. **Auto match** also re-lights the subject (**Scene light**: shading from the scene's light
   direction plus a rim of light in its colour) and adds **distance haze** the farther back the
   subject stands. Hold **Compare** (or `\`) to see before / after.
7. Fine-tune in **Match** (colour transfer, light wrap, re-light, haze, softness, grain, shadows),
   **Adjust** (subject, background or whole image), and **Layout** (position, canvas size, crop).
8. **Export** as JPG / PNG / WebP at any size, or export only the cut-out as a transparent PNG.

### Select & cut by hand

The AI decides on its own what the "front" is, which works best for people. For anything else, or to
fix its result, **Select & cut** (lasso button in the top bar, *Select & cut by hand* in the left
panel, or `L`) lets you choose:

* **Lasso**: draw around a part. **Polygon**: click corner after corner, click the first corner (or
  double-click, or Enter) to close. **Box**: drag a rectangle. **Magic wand**: click a colour (sky,
  wall, floor...) to select that area; the slider sets how close a colour must be, *Touching only*
  off selects that colour everywhere.
* Hold **Shift** to add to the selection, **Alt** to take away. Esc clears it.
* **Cut away** (or Delete) removes the selected parts, **Keep only this** removes everything else,
  **Bring back** restores cut parts of the photo, **Invert** swaps selected and not selected.
  Every cut is one Ctrl+Z.

Your work is **autosaved in the browser**: after closing or refreshing, the start screen offers
*Continue your last project*. The **New project** button (top left) starts over; the work you had
stays saved, so *Continue your last project* still brings it back until you add a picture to the new
project (that then becomes the last project).

### Shortcuts

| Key | Action | Key | Action |
|-----|--------|-----|--------|
| `V` | Move tool | `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `B` | Mask brush | `[` `]` | Brush size |
| `L` | Select & cut | `Delete` | Cut the selection away |
| `X` | Erase ↔ restore | `\` (hold) | Compare before / after |
| `C` | Crop | `Ctrl` + wheel, `Ctrl +/-/0` | Zoom / fit |
| `Enter` | Remove painted objects | Double-click ground | Stand the subject there |
| Arrows | Nudge subject (`Shift` = 10 px) | `Esc` | Leave brush / crop |

Double-click any slider to reset it.

---

## Why this stack

| Part | Choice | Reason |
|------|--------|--------|
| AI cut-out | **Python + FastAPI + [rembg](https://github.com/danielgatis/rembg)** (ISNet / BiRefNet ONNX models) | Best free open-source matting quality, runs on CPU (GPU optional), handles hair. Python is where these models live. |
| Editor | **React 19 + TypeScript + Vite** | Fast, typed, huge ecosystem; hot reload while you customise. |
| Image engine | **Canvas 2D + typed arrays** (no heavy libs) | All matching / adjustments run locally in the browser in real time; full-resolution export without uploading your final image anywhere. |
| State | **zustand** with full undo/redo history | Tiny and simple. |
| Online photos | Pexels / Unsplash / Pixabay / Openverse via backend | Keys stay on the server; the backend proxy also solves browser CORS limits for reading pixels. |

---

## How the "indistinguishable" matching works

| Problem that gives a fake composite away | What the editor does |
|---|---|
| Different colour of light (warm sunset, cool shade, street lamps) | White-balance match in linear light: the colour of the scene's light vs. the light in the subject's **whole original photo** (sky and clipped highlights ignored). Skin and clothes keep their own colours. |
| Different brightness of light (sun, shade, dusk, night) | Exposure match between the two photos (not the averages of the cut-out, which are dominated by clothes), with limits so faces are never washed out or crushed; gentle contrast match for harsh vs. soft light. |
| Halo of the old background around hair | Edge **defringe** (colour decontamination) + feather + shrink/grow. |
| Hard "sticker" edges | **Light wrap**: blurred background light bleeds over the subject's rim (kept to a thin rim, scaled to the subject's size). Auto match also trims the outline when the old background (e.g. a white studio) would show as a halo. |
| Subject sharper / cleaner than the scene | Auto-measured **softness** (blur) and **grain** (sensor noise) matching. |
| Floating subject | **Contact**, **cast** (projected on the ground, direction auto-estimated from the scene's light) and **drop** shadows: crisp and dark in direct sun, wide and soft in soft light. **Floor reflection** for wet or polished floors (switch it on in Match → Shadows). |
| Final unification | Whole-image grade, film grain and vignette over both layers. |

All of it is editable by hand afterwards, and every change is undoable.

---

## Project structure

```
background editor/
├─ start.bat / start.ps1        one-click start (Windows)
├─ backend/                     FastAPI service
│  ├─ app/main.py               routes: /api/health, /api/remove-background,
│  │                            /api/backgrounds/search, /api/proxy-image
│  ├─ app/segmentation.py       rembg models -> alpha mask PNG
│  ├─ app/backgrounds.py        Pexels / Unsplash / Pixabay / Openverse search
│  ├─ app/proxy.py              safe image downloader (blocks private networks)
│  ├─ app/free_ai.py            free cloud AI (Hugging Face Spaces, Pollinations)
│  ├─ app/generate.py           optional paid cloud AI (Replicate, owner-configured)
│  ├─ download_models.py        pre-download models
│  └─ requirements.txt, .env.example
└─ frontend/                    React + TypeScript editor
   └─ src/
      ├─ lib/render.ts          compositing pipeline (cached stages)
      ├─ lib/adjust.ts          tone/colour adjustments + Lab harmonisation
      ├─ lib/color.ts           Lab maths, statistics, 3D LUTs
      ├─ lib/filters.ts         fast gaussian blur, grain, vignette
      ├─ lib/analysis.ts        auto-match: noise, sharpness, light direction
      ├─ lib/brush.ts           mask erase / restore brush
      ├─ lib/selection.ts       Select & cut: lasso, polygon, box, magic wand
      ├─ actions.ts             upload, AI, placement, crop, export
      ├─ store.ts               document state + undo/redo
      └─ components/            Stage (canvas), panels, background search
```

## API (backend)

| Method | Path | Purpose |
|---|---|---|
| GET  | `/api/health` | models, configured photo providers |
| POST | `/api/remove-background` | multipart `file`, `model`, `alpha_matting`, `post_process` → grayscale mask PNG |
| GET  | `/api/backgrounds/search?q=&provider=&page=&orientation=` | normalised photo results |
| GET  | `/api/proxy-image?url=` | download a public image (http/https only, no private IPs, max 30 MB) |
| POST | `/api/inpaint` | multipart `image`, `mask` (white/opaque = remove) → repaired PNG (local LaMa) |
| POST | `/api/generate/person` | multipart `face`, `description`, `lighting`, `consent=true`, `provider=free\|replicate\|auto` → full-body photo (header `X-Generated-By` names the model) |
| POST | `/api/generate/scene` | form `description`, `aspect`, `provider` → background photo |

## AI models

Choose in the left panel. Each downloads once to `%USERPROFILE%\.rembg\models`.

Measured on this project's 8 GB, CPU-only PC (4 photos, 2048 px).

| Model | Size | Speed / photo | Peak RAM | Quality |
|---|---|---|---|---|
| `u2net` (2020) | 170 MB | ~0.8 s | ~0.9 GB | works at 320 px: soft, blurry edges, loses flyaway hair |
| `isnet-general-use` (2022, **default**) | 170 MB | ~2.3 s | ~1.5 GB | works at 1024 px: sharp edges, keeps most loose hair |
| `birefnet-general-lite` (2024) | 215 MB | ~160 s | ~3.3 GB | finest hair, removes background bits the others keep; needs a GPU to be practical |
| `birefnet-portrait` / `birefnet-general` | 930 MB | slower still | more | best quality; GPU or 16 GB RAM recommended |
| `u2net_human_seg` | 170 MB | ~1 s | ~0.9 GB | people only |

Tick **Fine hair & fur** for alpha matting on difficult edges (slower).

Object removal uses **LaMa** (Apache-2.0, ~200 MB, `backend/models/lama_fp32.onnx`), downloaded on
first use (or `python download_models.py lama`). It runs locally; nothing is uploaded.
NVIDIA GPU: `pip install rembg[gpu]` instead of `rembg[cpu]`.

## Troubleshooting

* **"AI backend offline"**: the backend runs in the background (no extra window) and `start.bat`
  restarts it automatically if it ever stops. Its log is `backend\backend.log` (the previous run's
  log is kept as `backend.log.previous`). Press Ctrl+C in the `start.bat` window to stop everything.
* **"The free AI has reached its limit for now"**: the free daily allowance is used up. Add the free
  Cloudflare keys (and/or `HF_TOKEN`) to `backend/.env` (see *Cloud AI generation*), or wait.
* **"The AI service is not installed on this computer yet"**: close the app and run `start.bat`
  again; it installs `gradio_client` automatically (one time).
* **"This video cannot be played by the browser"**: the video uses a format the browser cannot decode
  (often HEVC from an iPhone). Convert it to MP4 (H.264), or record with *Most Compatible*.
* **Camera: "No camera was found" / "blocked"**: connect a webcam, close apps using it (Zoom, Teams),
  and allow it in the address bar and in Windows *Settings → Privacy → Camera*.
* **The app seems frozen and the `start.bat` window title begins with "Select" or "Mark"**: a text
  selection in that window pauses everything that writes to it. Press Esc in the window. `start.bat`
  switches QuickEdit off, so a click no longer starts a selection, and its watchdog restarts the
  backend before printing anything.
* **Running `start.bat` twice**: it closes any older copy of this app's editor/backend first. If
  ports 8000 or 5173 are used by a *different* program, it tells you which one instead.

## Notes & limits

* Photos from online libraries keep their licence (shown under the background and on export).
  Check it before commercial use; Openverse search is limited to licences that allow modification.
* HEIC (iPhone) files: convert to JPG first (browsers cannot decode HEIC).
* Very large canvases (8K) export in a few seconds; the live preview works on a scaled copy.
