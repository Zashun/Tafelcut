# Tafelcut v2 – Projektdokumentation (`PROJECT_DOCS.md`)

Zentrale, dauerhafte Architektur- und Funktionsübersicht für **Tafelcut v2** (KI-gestützter Let's-Play-Vorschnitt-Editor auf Basis von Tauri v2, React 19 + TypeScript + Tailwind CSS v4 und einem sequenziellen Python-Analyse-Worker für `≤ 8 GB VRAM`).

---

## 1. Ordner- & Dateistruktur

### Projektverzeichnis (`c:\Projekte\TafelCut_V2`)
```text
TafelCut_V2/
├── index.html                        # HTML-Entry (lang="de", Dark-NLE-Basis)
├── package.json                      # Scripts: dev, build, typecheck, test, tauri
├── tsconfig.json                     # Striktes TypeScript (ES2022, bundler)
├── vite.config.ts                    # Vite + React + @tailwindcss/vite (Port 1420)
├── PROJECT_DOCS.md                   # Diese Projektdokumentation
├── scripts/
│   └── generate-icons.mjs            # Generiert PNG- & Windows-ICO-Icons
├── src/                              # React-Frontend (TypeScript)
│   ├── main.tsx                      # React Root-Mount
│   ├── App.tsx                       # 3-Zonen-NLE-Shell, Drag & Drop, Events, Hotkeys
│   ├── index.css                     # Tailwind v4 + NLE-Farb-/Schraffur-Utilities
│   ├── types/
│   │   └── project.ts                # Zentrales TypeScript-Datenmodell & Defaults
│   ├── store/
│   │   └── useProjectStore.ts        # State, Undo/Redo, Playhead, KI-Tagebuch-Log
│   ├── services/
│   │   └── tauriBridge.ts            # Typisierte invoke()/listen()-Wrapper
│   ├── utils/
│   │   ├── timelineMath.ts           # Red-Zone-Clipping, Netto-Dauer, Balanced Splits, MDX-Default, FCPXML/EDL
│   │   └── timelineMath.test.ts      # Vitest Unit-Tests (8 Tests)
│   └── components/
│       ├── DropZoneWorkspace.tsx     # Leerer Start-Workspace mit nativer Drop-Zone
│       ├── TopBar.tsx                # Datei-Aktionen, Profil, Fortschritt+ETA-Popover, Stats
│       ├── VideoPreview.tsx          # HTML5-Player (Original/Proxy), Skip-Cooldown, J/K/L
│       ├── InspectorPanel.tsx        # Schnitt-Details, KI-Regeln (inkl. Lacher-Schutz), Spur-Info & KI-Tagebuch
│       ├── TrackConfirmModal.tsx     # „Auf welchen Spuren sind die Stimmen?“ + 8s-Anhören + MDX-Net-Toggle
│       ├── SetupCheckModal.tsx       # Schlichtes 1-Klick-Setup („Einrichten“) + Tech-Details
│       ├── HighlightsModal.tsx       # KI-Highlights (≤ 60s), Einzel-Vorschau, Effekte & 9:16-Text
│       ├── HighlightPlayerWindow.tsx # Zweites Tauri-Player-Fenster (?highlightPreview=1)
│       ├── ExportStudioModal.tsx     # Folgen nach Anzahl/Netto-Dauer, Highlights, Presets, CQP-Probe
│       └── Timeline/
│           ├── TimelineContainer.tsx # 4-Spur-Timeline (Red Zones, Schnitte, Folgen, Zoom/Snap)
│           ├── WaveformCanvas.tsx    # Dynamisch normalisierte Wellenform (~88% Höhe)
│           └── TranscriptTrack.tsx   # Zeit-synchronisierte Satz-/Wort-Blöcke
├── src-tauri/                        # Rust-Backend (Tauri v2)
│   ├── Cargo.toml                    # Abhängigkeiten (tauri 2, reqwest, tokio, dialog, chrono)
│   ├── tauri.conf.json               # assetProtocol, CSP, Fenstergröße, Icons
│   ├── capabilities/default.json     # core:default, dialog:default
│   └── src/
│       ├── main.rs                   # Windows GUI Entry
│       ├── lib.rs                    # Plugin-Setup, stiller Ollama-Autostart, Command-Registry
│       ├── models.rs                 # Serde-Structs (1:1 zu src/types/project.ts)
│       ├── storage.rs                # %APPDATA%\Tafelcut & %LOCALAPPDATA%\Tafelcut\cache
│       ├── system_check.rs           # Ollama-Autostart, Worker-Sync, uv-Auto-Setup, Pull
│       ├── media.rs                  # ffprobe, 75s Spur-Check, 8s-Preview, CUDA-Proxy + Cancel
│       ├── worker.rs                 # Python-Worker Subprozess, 15-Zeilen-stderr, Track-VAD
│       └── exporter.rs               # FFmpeg Trim/Concat, H.265 8-Bit CQP 23, FCPXML/EDL
└── python-worker/                    # Isolierte Sub-Prozess-Pipeline (≤ 8 GB VRAM)
    ├── requirements.txt              # numpy, requests, opencv, faster-whisper, silero-vad, ...
    ├── README.md                     # Manuelle Windows-CUDA-Installationshinweise
    ├── models.py                     # UTF-8-Stdio, JSON-Line emit_progress, keep_alive: 0
    ├── main.py                       # CLI (--mode analyze|split-episodes|inspect-tracks|check-env)
    └── stages/
        ├── stage0_inspect_tracks.py  # 75s Multi-Spur-Check + CPU Silero VAD + Mix-Check
        ├── stage1_inspect_proxy.py   # ffprobe-Fallback & bestätigte Spuren übernehmen
        ├── stage2_vocal_sep.py       # CUDA-geprüfte GPU-Vocal-Isolation (Light/HQ/Turbo), Kombi-Mix & Projekt-Cache
        ├── stage3_vad_whisper.py     # Silero VAD + faster-whisper + Sprecher-Zuordnung + ETA
        ├── stage4_text_llm.py        # 10-Min-Chunks, 300/400ms Wort- & -32dB Lacher-Schutz, Qwen 3.5
        ├── stage5_visual_check.py    # OpenCV Frame-Diff (0 VRAM) + multimodales Qwen 3.5
        ├── stage6_episode_split.py   # Gleichmäßiges Netto-Folgen-Splitting via Qwen 3.5
        └── stage7_highlights.py      # Highlight-Erkennung (Audio-Peaks, Transkript, OpenCV, Qwen 3.5)
```

### Persistente Laufzeit-Pfade (Windows)
| Pfad | Inhalt |
| --- | --- |
| `%APPDATA%\Tafelcut\settings.json` | App-Einstellungen (`firstRunCompleted`, `preferredModels`, `autoBackgroundProxyForMp4`, `trackPresets`) |
| `%APPDATA%\Tafelcut\bin\uv.exe` | Automatisch heruntergeladener portabler Python-Manager |
| `%APPDATA%\Tafelcut\python-worker\` | Synchronisierte Python-Worker-Skripte (überleben `.exe`-Updates) |
| `%APPDATA%\Tafelcut\python-worker\.venv\` | Verwaltete Python-3.11-CUDA-Umgebung |
| `%LOCALAPPDATA%\Tafelcut\projects\` | Automatisch gespeicherte `.tafelcut`-Projektdateien (`<Projektname>_<id>.tafelcut`, Standard-Ordner im Öffnen-Dialog) |
| `%LOCALAPPDATA%\Tafelcut\cache\_models\` | Dauerhaft gecachte ONNX-Modelle (`UVR_MDXNET_1_9703.onnx`, `UVR-MDX-NET-Inst_HQ_3.onnx`) |
| `%LOCALAPPDATA%\Tafelcut\cache\<video_hash>\` | `proxy_720p.mp4`, `waveform_original.json`, `preview_s<stream>.m4a` |
| `%LOCALAPPDATA%\Tafelcut\cache\<project_id>\` | `analysis_input.json`, `pipeline_state.json`, `vocal_cache_meta.json`, `whisper_transcript_cache.json`, `voice_mix_isolated_*.wav`, `voice_track_*.wav`, `analysis_vocals_16k.wav`, `vocals_preview.m4a`, `keyframes/`, `filter_ep_*.txt` |

---

## 2. Tauri-Commands (`invoke`)

| Command | Modul | Zweck |
| --- | --- | --- |
| `load_app_settings` / `save_app_settings` | `storage.rs` | Lädt/speichert `%APPDATA%\Tafelcut\settings.json` |
| `load_project` / `save_project` | `storage.rs` | Lädt/speichert `.tafelcut`-Projektdateien (atomar als JSON) |
| `get_projects_dir` / `autosave_project` | `storage.rs` | Verwaltet `%LOCALAPPDATA%\Tafelcut\projects\` & automatisches Speichern (bei Import, Änderung & Analyse-Ende) |
| `get_cache_stats` / `cleanup_old_cache` | `storage.rs` | Misst & leert inaktive Cache-Ordner (älteste zuerst, > 7 Tage oder alle; aktives Projekt & `_models` immer geschützt) |
| `check_system` | `system_check.rs` | Prüft Ollama (inkl. Autostart), FFmpeg/NVENC, GPU/VRAM, Python-Worker |
| `setup_python_worker` | `system_check.rs` | Lädt `uv.exe`, erstellt Python-3.11-`.venv`, installiert CUDA-PyTorch & `requirements.txt` |
| `pull_ollama_model` | `system_check.rs` | Lädt Ollama-Modell via `/api/pull` mit Fortschritt |
| `create_project_from_video` | `media.rs` | Schneller Import: `ffprobe` + 75s Spur-Check (`-map 0:<streamIndex>`) + echte Wellenform |
| `cancel_media_load` | `media.rs` | Beendet laufenden Import-Prozess |
| `start_background_proxy` | `media.rs` | Startet asynchronen 720p-CUDA-Proxy (`scale_cuda=1280:-2`, `-r 30`, `h264_nvenc p1 cq 30`) |
| `cancel_background_proxy` | `media.rs` | Setzt `AtomicBool`-Cancel-Token, killt FFmpeg sofort, löscht `.tmp.mp4`, sendet `cancelled` |
| `render_track_preview` | `media.rs` | Extrahiert 8s AAC-Vorschau genau eines Streams (lautestes aktives Fenster) |
| `inspect_audio_tracks_vad` | `worker.rs` | Startet CPU-Silero-VAD-Schnellscan aller Audiospuren (Fallback auf Rust-Werte) |
| `start_analysis` | `worker.rs` | Synchronisiert Worker-Skripte, startet `main.py --mode analyze`, streamt Events & 15-Zeilen-`stderr` |
| `cancel_analysis` | `worker.rs` | Beendet aktive Analyse-Prozessstruktur (`taskkill /T /F`) |
| `compute_episode_splits` | `worker.rs` | Ruft `main.py --mode split-episodes` (Modi `by_count` / `by_duration`) auf |
| `find_highlights` | `worker.rs` | Ruft `main.py --mode find-highlights` auf (nur behaltene Bereiche, Vorauswahl ≤ 60s) |
| `estimate_export_size` | `exporter.rs` | Exakt für CBR/VBR; optional **3×2s FFmpeg-CQP-Stichprobe** |
| `start_export` | `exporter.rs` | Schneidet **Originaldatei** (`hevc_nvenc`, 8-Bit `yuv420p`, `hvc1`, CQP 23) + optionale 16:9/9:16 Highlights |
| `render_highlight_preview` | `exporter.rs` | Rendert schnelle Highlight-Vorschau (16:9 / 9:16) in `%LOCALAPPDATA%\Tafelcut\cache\<project_id>\` |
| `open_highlight_preview_window` | `exporter.rs` | Öffnet/aktualisiert das zweite native Player-Fenster (`highlight-preview`) |
| `get_highlight_preview_state` | `exporter.rs` | Liefert die aktuelle Vorschau-Datei & das Format für das zweite Player-Fenster |
| `cancel_export` | `exporter.rs` | Beendet aktiven Export-Prozess |
| `export_nle_project` | `exporter.rs` | Exportiert FCPXML v1.10 oder CMX 3600 EDL für DaVinci Resolve |

---

## 3. Tauri-Events (`emit` / `listen`)

- `media-load-progress`: Fortschritt für `probe`, `tracks`, `waveform`, `done`, `error`.
- `proxy-progress`: `{ projectId, percent, speed, message, status: running|completed|cancelled|error, proxyPath, error }`.
- `python-setup-progress`: `{ step, percent, message, logLine, status, error }`.
- `ollama-pull-progress`: `{ model, status, completedBytes, totalBytes, percent, done, error }`.
- `analysis-progress`: `{ stage, totalStages, stageName, percent, stagePercent, etaSec, message, diaryEntry, diaryKind, status, vramHintMb, resultPayload }`.
- `export-progress`: `{ currentEpisode, totalEpisodes, episodeName, percent, speed, message, status, outputFiles }`.
- `highlight-preview-updated`: `{ videoPath, format, title, updatedAtMs }` (aktualisiert das zweite Vorschau-Fenster live).

---

## 4. Python-Worker CLI-Schnittstelle (`python-worker/main.py`)

```text
python main.py --mode check-env
python main.py --mode inspect-tracks --project-json <in.json> --output-json <out.json>
python main.py --mode analyze --project-json <in.json> --workdir <cache_dir>
python main.py --mode split-episodes --project-json <in.json> --output-json <out.json> \
               --split-mode <by_count|by_duration> --desired-count <N> \
               --target-min <M> --tolerance-min <T>
python main.py --mode find-highlights --project-json <in.json> --output-json <out.json> \
               --workdir <cache_dir> --max-duration 60
```

**Modell-Profile (Qwen 3.5 nativ multimodal, `"think": false`, Entladen via `keep_alive: 0` erst am Ende):**
- **Turbo:** Whisper `small` + Ollama `qwen3.5:4b` (Text & Vision in einer Instanz)
- **Qualität:** Whisper `large-v3-turbo` + Ollama `qwen3.5:9b` (Text & Vision in einer Instanz)

---

## 5. Wichtige Änderungen dieses Durchlaufs

1. **Schnitt-Padding & Skip-Loop behoben:** Standard-Padding auf `300 ms` (nach letztem Wort) / `400 ms` (vor nächstem Satz) erhöht; Pausen-Schnitte werden gegen exakte Whisper-Wort-Timestamps **und** reale 20ms-Audio-Energie (`analysis_vocals_16k.wav`) abgesichert. Der Player springt auf `cut.end + 0.05` mit `250 ms` Cooldown-Ref-Lock (`lastSkipRef`) und `video.seeking`-Guard.
2. **Wellenform optisch normalisiert:** Dynamische 98.-Perzentil-Referenz + Wahrnehmungskurve (`^0.62`) auf ~90 % Spurhöhe in `WaveformCanvas.tsx`, sodass auch leise `-18 dB`-Mikrofone klar lesbar sind.
3. **Transparenter Fortschritt & KI-Tagebuch:** Breites Fortschritts-Badge in der Top-Bar (`Schritt X/6: Name · % · ETA`) mit klickbarem Detail-Popover (Gesamt- & Schritt-ETA + verstrichene Zeit) sowie verständliches **KI-Tagebuch** im Ich-Stil unter *KI-Regeln & Schwellenwerte*.
4. **Proxy-Abbruch gefixt:** `AtomicBool`-Cancel-Token + `proxy_job_id` + `try_wait()`-Polling (100 ms); beim Klick auf `X` wird FFmpeg sofort per `child.kill()` beendet, `.tmp.mp4` gelöscht, der CPU-Fallback übersprungen und `status: "cancelled"` gesendet.
5. **Silent-Setup:** `ollama serve` startet beim App-Start lautlos im Hintergrund (`CREATE_NO_WINDOW`). `SetupCheckModal` zeigt standardmäßig nur einen ruhigen Button (**„Einrichten“**) mit verständlichen Texten; technische Logs liegen eingeklappt unter *„Technische Details“*.
6. **Echte Spur-Analyse & interaktive Bestätigung:** Explizites FFmpeg-Mapping `-map 0:<streamIndex> -vn -sn -dn` behebt den Duplikat-Bug (identische dB-Werte). Neuer `TrackConfirmModal` mit Mehrfachauswahl, 8s-Anhören-Button, Sprecher-Namen, pro-Spur-Toggle für Vocal-Isolation (`MDX-Net`) und Merken pro Spur-Anzahl (`trackPresets`). Ausgewählte Sprachspuren werden per `loudnorm=I=-16:TP=-1.5:LRA=11` angeglichen und Sprechern zugeordnet.
7. **Eigene Kontext-Hinweise (`customPrompt`):** Mit höchster Priorität sowohl in den `system_prompt` als auch in den `user_prompt` von Qwen 3.5 verdrahtet (inkl. Bestätigung im KI-Tagebuch).
8. **Export-Folgen-Splitting:** Neue Modi **„Nach Folgen-Anzahl“** und **„Nach Ziel-Dauer (Netto)“** rechnen strikt auf Basis der **Netto-Dauer** und verteilen gleichmäßig (`Math.ceil(netto / zielDauer)` verhindert Mini-Restfolgen), mit Live-Aktualisierung der rechten Ausgabedateien-Liste und optionaler Wahl der Export-Audiospur.
9. **Audio-Energie-Safeguard gegen weggeschnittene Lacher:** `stage4_text_llm.py` (`guard_pause_cut`) prüft jede geplante Sprechpause (deterministisch & LLM-Vorschläge) anhand der 20-ms-RMS-Hüllkurve aller einzelnen Sprachspuren (Elementwise-Max gegen `amix`-Dämpfung). Ausschläge ≥ konfigurierbarem Schwellenwert (Standard `-32 dB`, mind. `150 ms`, überbrückt Lücken ≤ `160 ms`) spalten den Schnitt-Block sauber mit Pre-/Post-Padding auf oder verwerfen zu kurze Rest-Stille unter `minPauseSec`. Einstellbar unter *KI-Regeln & Schwellenwerte* (`audioEnergySafeguardEnabled`, `audioEnergyThresholdDb`).
10. **Vocal-Isolation pro Spur (`MDX-Net`):** `TrackConfirmModal` bietet pro ausgewählter Sprachspur den Toggle **„Enthält auch Game-Audio (Stimmen isolieren)“** (Standard: AN bei 1-Spur-Aufnahmen, Mix/Game-Spuren oder `< 25 %` Stille-Anteil; gespeichert in `trackPresets`). `stage2_vocal_sep.py` überspringt die Isolation nur noch für Spuren, die explizit als reines Mikrofon (`false`) markiert wurden.
11. **Massive Beschleunigung der Vocal-Isolation (`stage2_vocal_sep.py`):**
    - **Windows-CUDA-DLL-Preloading & Verifikation:** Lädt PyTorchs gebündelte CUDA-12-/cuDNN-9-DLLs (`os.add_dll_directory(torch/lib)` + `ort.preload_dlls()`) vor ONNX Runtime, prüft die aktive ONNX-Session (`CUDAExecutionProvider`) und protokolliert GPU vs. CPU-Fallback klar im KI-Tagebuch. `setup_python_worker` installiert `torch`/`torchvision`/`torchaudio` (`cu124`) nach `requirements.txt`, entfernt das von `faster-whisper`/`silero-vad` mitgezogene CPU-`onnxruntime` und pinnt `onnxruntime-gpu>=1.19.0,<1.24.0` (CUDA 12 kompatibel); `check-env` prüft via `nvidia-smi` sowohl `torch+cuda` als auch `CUDAExecutionProvider`.
    - **Whisper-optimierte Parameter & 3 Modi (`vocalIsolationMode`):** Standardmäßig `mdx_fast` (`UVR_MDXNET_1_9703.onnx`, ~28 MB statt 67 MB, `overlap=0.05`, `segment_size=256` passend zu `dim_t` für natives ONNX-CUDA ohne `onnx2torch`-Umwandlung, `batch_size=4` auf 8 GB / `8` auf 12 GB VRAM, `enable_denoise=False` + automatischer VRAM-OOM-Fallback); wahlweise `mdx_hq` (`UVR-MDX-NET-Inst_HQ_3.onnx`, `overlap=0.08`) oder `turbo_filter` (`DeepFilterNet` bzw. FFmpeg Bandpass + `afftdn` in wenigen Sekunden).
    - **Keine doppelte Isolation, 6-Min-Chunking & Projekt-Cache:** Mehrere Game-Audio-Spuren werden vorab per FFmpeg zusammengefasst und per `-f segment -segment_time 360` samplegenau in 6-Minuten-Blöcke aufgeteilt. Jeder Block wird einzeln per `MDX-Net` isoliert, direkt als 16-kHz-Mono-WAV gespeichert, temporäre Dateien gelöscht und RAM/VRAM via `gc.collect()` + `torch.cuda.empty_cache()` sofort freigegeben (RAM bleibt auch bei 4h+ Aufnahmen konstant < 2–3 GB), anschließend per FFmpeg `concat` + globalem `loudnorm` zusammengefügt. Ergebnisse werden per Hash-Fingerprint (`vocal_cache_meta.json`) strikt in `%LOCALAPPDATA%\Tafelcut\cache\<project_id>\` gecacht.
12. **Automatisches Highlight-Video (Quer- & Hochformat, ≤ 60 Sek.):**
    - **`stage7_highlights.py` (`--mode find-highlights`):** Analysiert ausschließlich behaltene Szenen (`compute_keep_intervals`) anhand von dB-/RMS-Peaks, Whisper-Transkript und OpenCV-Frame-Diff (0 VRAM). Qwen 3.5 (`"think": false`, `keep_alive: 0`) bewertet die besten Momente mit Titel, Begründung & Score und trifft eine Vorauswahl ≤ 60 s.
    - **`HighlightsModal.tsx` & `HighlightPlayerWindow.tsx`:** Kandidatenliste mit Checkbox, Live-Dauer (`Xs / 60s`), Einzel-Clip-Vorschau, Effekte-Toggles (*Fade-Übergänge*, *Peak-Rütteln*), editierbarem zweizeiligem Hochformat-Text (Standard: `Neues Video Online auf YouTube` / `@Tafelschnulzen`) und zweitem nativem Tauri-Player-Fenster (`highlight-preview`).
    - **FFmpeg-Export (`exporter.rs` & `ExportStudioModal.tsx`):** Optionale Checkboxen für Querformat (`16:9`) und Hochformat (`9:16`, 1080×1920 ohne Rangezoome: geblurrter Hintergrund via `gblur`, scharfes Original mittig via `overlay`, zentrierter 2-Zeilen-Text via UTF-8 `textfile` + `drawtext`).
13. **Portable-Build & 1-Klick-Einrichtung für frische Windows-PCs:**
    - `lib.rs` (`init_portable_path`) hängt beim App-Start `<exe_dir>\bin`, `<exe_dir>`, `%APPDATA%\Tafelcut\bin` und `%LOCALAPPDATA%\Programs\Ollama` vorn an `PATH` an, sodass Rust und Python mitgeliefertes `ffmpeg.exe`/`ffprobe.exe` ohne Systeminstallation finden.
    - `system_check.rs` (`ensure_ollama_installed_and_running`) lädt und installiert Ollama auf frischen PCs per `OllamaSetup.exe /VERYSILENT /NORESTART` (ohne Admin-Rechte) automatisch lautlos im Hintergrund, richtet danach `uv` + Python 3.11 + CUDA 12 (`torch`/`torchvision`/`torchaudio` `cu124`, `onnxruntime-gpu<1.24`) ein und lädt das Qwen-3.5-Modell.
    - Fertiges Paket unter `release/Tafelcut_v2_Portable/` und `release/Tafelcut_v2_Portable.zip`.
14. **Autosave, Projekt-Umbenennung, Whisper-Cache, Schritt-Auswahl, Cache-Bereinigung & schnelle Bild-Prüfung:**
    - **Autosave & Umbenennung:** Projekte lassen sich direkt in der Top-Bar umbenennen und werden atomar unter `%LOCALAPPDATA%\Tafelcut\projects\` automatisch gespeichert (nach Video-Import, 1,5 s nach jeder Änderung sowie nach KI-Analyse). Der Öffnen-Dialog startet direkt in diesem Ordner.
    - **Whisper-Transkript-Cache (`stage3_vad_whisper.py`):** Cacht Transkripte in `whisper_transcript_cache.json` (Fingerprint aus WAV + Modell + Padding); kann über die Checkbox *„Whisper-Transkript neu erstellen (Cache überschreiben)“* gezielt überschrieben werden.
    - **Selektive KI-Schritte (`enabledStages`):** Im Start-Dialog der Analyse sind alle 5 Stufen einzeln an-/abwählbar (`main.py` überspringt abgewählte Schritte sauber; `stage4_text_llm.py` bewahrt manuelle Schnitte).
    - **Cache-Manager (`storage.rs` & `SetupCheckModal.tsx`):** Zeigt Gesamt-/Inaktiv-Größe und löscht per Knopfdruck älteste inaktive Cache-Ordner (> 7 Tage oder alle), schützt das aktuell offene Projekt (inkl. Video-Proxy-Cache) und `_models` immer.
    - **10× schnellere Bild-Prüfung (`stage5_visual_check.py`):** Einzelner persistenter `cv2.VideoCapture` (chronologisch sortiert), 3-Stufen-OpenCV-Vorfilter (`< 7.5` Standbild-Cut, `> 28.0` Action-Keep, nur dazwischen Vision-KI), 2er-Side-by-Side-Contact-Sheet (`640×180`, ~75 % weniger Vision-Tokens) und Deckel auf max. 25 Vision-KI-Aufrufe pro Video.
    - **Dynamisches Text-Chunking (`stage4_text_llm.py`):** Chunks begrenzt auf max. 6 Min. **und** max. 9.000 Zeichen (~3.000 Tokens) mit kompaktem Zeilenformat, JSON-Repair und Auto-Retry.
15. **FFmpeg 8/9+ Export-Fix (`exporter.rs`):** `filter_complex_file_flag()` erkennt einmalig die FFmpeg-Version und nutzt ab FFmpeg 7+ (inkl. mitgeliefertem FFmpeg 9.1) automatisch `-/filter_complex` statt des in FFmpeg 8+ entfernten `-filter_complex_script` (Fallback auf `-filter_complex_script` für FFmpeg ≤ 6). Behebt alle Haupt-, WAV- und Highlight-Exporte.
16. **GPU-Export-Performance-Fix (`exporter.rs`):** Ersetzt den langsamen Einzel-`trim`/`concat`-Filtergraph (0.29×) durch segmentweises Fast-Seek-Encoding (`-ss <start> -i <src> -t <dur>`) mit Zero-Copy-GPU-Pipeline (`-hwaccel cuda -hwaccel_output_format cuda` → NVENC `-preset p4`, automatischer Fallback auf CUDA-Decode/CPU-Decode bei inkompatiblen Streams), verlustfreiem PCM-Zwischenaudio in temporären `.mkv`-Segmenten (0 ms A/V-Drift über 100+ Schnitte) und sofortigem finalem `concat`-Mux (`-c:v copy -c:a aac -b:a 320k -movflags +faststart`). Auch `separate_wavs` nutzt jetzt Fast-Seek + `concat`.
17. **RTX 50-Serie (Blackwell `sm_120`) Whisper-Fix (`stage3_vad_whisper.py`):** Importiert `faster_whisper`/`ctranslate2` vor `torch` (damit `ctranslate2` seine eigenen cuBLAS-DLLs statt PyTorchs `cu124`-cuBLAS lädt), erkennt Blackwell-GPUs (`sm_120+`) und startet dort direkt mit `float16` statt `int8_float16`, plus automatische Fallback-Kette (`float16` → `float32` → Multi-Thread-CPU `int8`) bei `CUBLAS_STATUS_NOT_SUPPORTED`/CUDA-Fehlern während `transcribe()`.
18. **Version 0.5.0, Beenden-Abfrage & Ordner-Lock-Fix (`lib.rs`, `system_check.rs`, `App.tsx`):**
    - Einheitliche Versionierung auf **v0.5** (`0.5.0` in `package.json`, `Cargo.toml`, `tauri.conf.json`, `TopBar`).
    - Beim Start wechselt das Arbeitsverzeichnis (`set_current_dir(temp_dir)`) weg vom Portable-Ordner und auch `ollama serve` startet mit `current_dir(temp_dir)` – Windows sperrt den Portable-Ordner dadurch nie mehr.
    - Beim Klick auf `X` (oder Alt+F4) erscheint der Dialog **„Tafelcut wirklich beenden?“** (mit Warnung bei laufender Analyse/Export/Proxy); bei „Ja, beenden“ wird vorher automatisch gespeichert, `confirm_app_exit` beendet alle aktiven Kindprozesse (Python, FFmpeg, Proxy, Export sowie von Tafelcut gestartetes `ollama serve`) und schließt alle Fenster per `app.exit(0)`.
19. **Zero-CMD-Flash, Standby-Sperre & Fast-Seek-GPU-Highlights (`lib.rs`, `system_check.rs`, `exporter.rs`, `HighlightsModal.tsx`, `models.py`):**
    - **Kein CMD-Blitzen beim Start:** `DETACHED_PROCESS` bei `ollama serve` entfernt (nur `CREATE_NO_WINDOW`, damit alle ~20 Ollama-GPU-Probes unsichtbar bleiben) und `_patch_windows_no_window_subprocess()` in `models.py` direkt beim Import aktiviert.
    - **Windows-Standby-Sperre (`SleepInhibitor`):** Win32 `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` verhindert PC-Standby während KI-Analyse, Export, Highlight-Vorschau und Hintergrund-Proxy (wird per RAII-`Drop` automatisch zurückgesetzt).
    - **Highlight-Vorschau 50× schneller auf GPU + Fortschritt + Abbrechen:** `render_highlight_video` nutzt jetzt Fast-Seek pro Clip (`-hwaccel cuda -ss start -t dur -i src`) statt linearem 4h-CPU-`trim`, streamt Live-Fortschritt (`highlight-preview-progress` mit `%`, Speed & ETA) in `HighlightsModal.tsx` und unterstützt sofortiges Abbrechen via `cancel_highlight_preview`.
20. **Version 0.6.0 – Präziser KI-Schnitt, Live-Presets, Spiel-Kontext, „Neu schneiden“ & 5-Stufen-Analyse (`stage4_text_llm.py`, `stage5_visual_check.py`, `cutPresets.ts`, `InspectorPanel.tsx`, `TopBar.tsx`, `App.tsx`):**
    - **5-Stufen-Pipeline:** `stage6_episode_split.py` wurde aus der regulären KI-Analyse entfernt (`TAFELCUT_TOTAL_STAGES=5`); Folgen-Splitting läuft nur noch bei Bedarf im Export-Studio (`--mode split-episodes`).
    - **Satz-ID-System & Satzenden-Schutz:** Transkriptzeilen werden durchnummeriert (`#1..#N`). Qwen gibt `start_id`/`end_id` zurück; `resolve_cut_bounds()` prüft offene deutsche Satzenden/Konjunktionen und setzt Schnittkanten strikt in stille Lücken mit Pre-/Post-Padding – nie mitten ins Wort oder einen Satz.
    - **Spiel-Setting, Auto-Spiel-Briefing & Rolling-Context:** Neues Feld `gameContext`, einmaliges 4-Zeilen-Spiel-Briefing vor dem Chunking, schreibgeschützter Vorgänger-Kontext (`[KONTEXT VORHER – NICHT SCHNEIDEN]`) und 2-Satz-`chunk_summary` zwischen allen Abschnitten (inkl. Regel-Echo im KI-Tagebuch).
    - **Aufgeschlüsselte 2-Spalten-Regeln & Live-Presets (`cutPresets.ts`):** Neue Kategorie `tech_issue`, getrennte Boxen **„Darf geschnitten werden“** und **„Niemals schneiden“** (`protectTutorials`, `protectIngameActivities`, `protectShortBanter`) sowie 3 sofort ohne Neuanalyse umschaltbare Presets (**Sanft · Ausgewogen · Straff**). Manuelle Schnitte (`source === "manual"`), `userOverride` und `visualKept` bleiben beim Preset-Wechsel geschützt.
    - **RL-vs-InGame-Sichtprüfung (`stage5_visual_check.py`):** OpenCV behält aktive Spielbewegung bei `off_topic`/`private_talk` (`diff > 22.0`), und das Vision-LLM erhält `gameContext` + Zitat (bei `keep: true` wird `visualKept: true` gesetzt).
    - **„Neu schneiden“-Button (`TopBar.tsx`):** Wird nach der ersten KI-Analyse aktiv (`project.transcript.length > 0`) und startet direkt nur Stufe 4 + 5 mit geänderten Regeln, Spiel-Setting & eigenem Kontext – ohne Spur-Check, Isolation oder Whisper neu auszuführen.
21. **Version 0.7.0 – Schnitt-Prüf-Fenster, De-Click-Audio, Auto-Sprachschutz, EMA-ETA & Zero-CMD-Flash (`CutReviewModal.tsx`, `VideoPreview.tsx`, `exporter.rs`, `stage3_vad_whisper.py`, `stage4_text_llm.py`, `stage5_visual_check.py`, `models.py`, `TopBar.tsx`):**
    - **Schnitt-Prüf-Modus (`CutReviewModal.tsx`):** Eigenes großes Fenster (Button **„Prüfen“** in der Top-Bar) mit großem Video-Player, Filter-Chips (*Off-Topic/Privat*, *Unsicher < 85%*, *Menü/AFK*, *Technik/Wiederh.*, optionale *Pausen*, *Nur Ungeprüfte*), einstellbarem Vor-/Nachlauf (`2–8 s`), Notfall-Kontext-Sprüngen (`-10s/-5s/+5s/+10s`, klickbare ±25s-Mini-Timeline), „Übergang prüfen“ (`W`) & „Ins Geschnittene reinhören“ (`F`), 3-Teile-Transkript-Kontext, dauerhaften `reviewed`-Häkchen und Hotkey-Badges (`Enter`, `X/Entf`, `P/N`, `Space`).
    - **Knacksfreies Audio:** Automatische **15-ms-Micro-Fades** (`afade`) pro Segment in `exporter.rs` (Haupt- und WAV-Export, GPU-Zero-Copy bleibt erhalten) sowie automatischer **45-ms-De-Click-Fade** in `VideoPreview.tsx` und `CutReviewModal.tsx`.
    - **Genuschelte Stimmen & Auto-Sprachschutz:** Whisper-VAD empfindlicher (`threshold=0.32`, `min_speech_duration_ms=120`, `no_speech_threshold=0.75`); `stage4_text_llm.py` filtert per Pre-Emphasis (`x[n] - 0.92 * x[n-1]`) ins Sprachband (~300–3400 Hz) und kalibriert die Schwelle automatisch aus Rauschen (15. Perz.) & Sprache (85. Perz.) in 3 Stufen (*Empfindlich / Normal (Auto) / Locker*).
    - **Ruhige EMA-ETA:** Gleitender Durchschnitt der letzten 5 Abschnitte/Bilder + Restzeit-Schätzung (`totalEtaSec`) in Python; `TopBar.tsx` zählt zwischen Updates ruhig im Sekundentakt herunter.
    - **Anti-CMD-Flash (Stufe 4 & 5):** Zusätzliches `STARTUPINFO(STARTF_USESHOWWINDOW, SW_HIDE)` in `models.py` & `main.py` und `models`-Import vor Drittanbieter-Paketen in allen Stages.
22. **Version 0.7.1 – Stufenloser Pausen-Spiel-Regler, Preset ab Playhead & schnelle Timeline-Navigation (`pausePadding.ts`, `useProjectStore.ts`, `InspectorPanel.tsx`, `VideoPreview.tsx`, `App.tsx`):**
    - **Verlustfreier Pausen-Spiel-Regler (`0.0 – 5.0 s`, `pausePadding.ts`):** Speichert `rawStart`/`rawEnd` pro Pausen-Schnitt relativ zu den exakten Whisper-Wortgrenzen (mit Lacher-Split-Schutz). Schieben wirkt live **ab Playhead** (alles davor bleibt unberührt); ein Button übernimmt den Wert mit `Strg+Z`-Schutz auf **alle** Pausen. Zu kurze Restpausen werden sauber ausgeblendet (`collapsedByPadding`) und beim Zurückdrehen wiederhergestellt.
    - **Preset nur ab Playhead anwenden (`applyCutPresetScoped`):** Bereichs-Umschalter *„Ab MM:SS“* vs. *„Ganzes Video“* direkt in der Preset-Karte (perfekt für Inkremental-/Grind-Spiele mit steigendem Pacing) plus **„Bis Playhead schützen (M)“** (`lockCutsBeforePlayhead`).
    - **Schnelle Timeline-Shortcuts:** `Tab` / `Shift+Tab` (plus `< Cut` / `Cut >` Buttons im Player) springt 2,5 s vor den nächsten/vorherigen Schnitt & spielt direkt ab; `Q` schaltet den ausgewählten/nächsten Schnitt sofort An ↔ Aus; `M` schützt alle Schnitte bis zum Playhead.
23. **Version 0.8.0 – GitHub-Repository, Windows-NSIS-Installer & Tauri Auto-Updater (`tauri.conf.json`, `updater.ts`, `UpdateNotification.tsx`, `.github/workflows/release.yml`, `scripts/release.ps1`):**
    - **Repository:** Öffentliches GitHub-Repo `https://github.com/Zashun/Tafelcut` mit automatischer GitHub Actions Release-Pipeline (`.github/workflows/release.yml`), die bei jedem `v*`-Tag auf `windows-latest` den signierten NSIS-Installer (`Tafelcut_*_x64-setup.exe` inkl. FFmpeg & `python-worker/`) und `latest.json` baut & veröffentlicht.
    - **Auto-Updater (`tauri-plugin-updater` + `tauri-plugin-process`):** Prüft beim App-Start (3 s) sowie alle 45 Minuten im laufenden Betrieb still auf neue GitHub-Releases. Zeigt unten rechts `UpdateNotification.tsx` mit **„Jetzt installieren“** (Autosave + Download-Fortschritt + automatischer Neustart) und **„Später“** (kompakter `Update vX.Y.Z`-Badge in der `TopBar`).
    - **1-Befehl-Releases:** Standardmäßig über das lokale Schnell-Release-Skript `.\scripts\release-local.ps1 -Version "X.Y.Z"` (~45 Sek. inkrementeller NSIS-Build + Signatur + `latest.json` + direkter Upload via `gh release create`). `.github/workflows/release.yml` dient als manuelles Cloud-Backup (`workflow_dispatch`).
24. **Version 0.9.0 – CapCut-Kompakt-Timeline, Ripple-Trim, No-Overlap, dicker Scrollbalken, Spurhöhen-Regler & interaktive Click-Tour (`rippleTimeline.ts`, `TimelineContainer.tsx`, `WaveformCanvas.tsx`, `TranscriptTrack.tsx`, `SpotlightTour.tsx`):**
    - **CapCut-Kompakt-Ansicht (Standard) & Vollansicht:** Timeline schrumpft live auf die Netto-Länge zusammen; geschnittene Bereiche erscheinen als schlanke rote Schnitt-Pins mit Beschreibungschip darüber (Doppelklick klappt in Vollansicht auf). Behaltene Clips haben blaue **Ripple-Trim-Griffe** zum direkten Verlängern/Verkürzen der Schnitte mit der Maus.
    - **CapCut-Wellenform & Skalierung:** Satte, gefüllte Verlauf-Wellenform in abgerundeten Clip-Karten, 3 Spurhöhen (`S / M / L`: `72 / 112 / 156 px`), griffiger 15-px-Scrollbalken (`.timeline-scrollbar`) und bis zu 65 % Fensterhöhe ziehbarer Timeline-Splitter.
    - **Kein Überlagern + bewusstes Verbinden + Präzisions-Schnitt:** `clampCutWithoutOverlap()` verhindert Schnitt-Überlagerungen; nahe Schnitte (`≤ 1,0 s`) zeigen ein explizites `🔗`-Verbinden-Symbol (`mergeAdjacentCuts`). Magnetische Schnitt-Führungslinie (`B`) + `I` / `O` / `Entf` (Mark-In / Mark-Out).
    - **Interaktive 8-Schritte-Click-Tour (`SpotlightTour.tsx`):** Geführtes Spotlight-Tutorial beim Erststart und jederzeit über `? Tour` in der Top-Bar.
25. **Version 0.9.1 – Bugfix Highlight-Vorschau bei Multi-Spur-Aufnahmen mit Proxy (`exporter.rs`):**
    - `render_highlight_video()` prüft nun per `probe_audio_stream_count()` die tatsächliche Anzahl der Audiospuren in der gewählten Eingabedatei und nutzt bei der 720p-Proxy-Vorschau ausschließlich `0:a:0` (statt die 5 Spuren des Originals auf dem 1-Spur-Proxy anzusprechen, was zu `Stream specifier ':a:1' matches no streams` führte). Bei Multi-Spur-Originalen mit OBS-Summenspur (`is_mix_sum`) wird zudem direkt die Summenspur genutzt, um Doppel-Mixing zu vermeiden.
26. **Version 0.9.2 – Separater Highlight-Export im Highlights-Tab & Cut-Auswahl im Inspektor abwählen (`exporter.rs`, `lib.rs`, `tauriBridge.ts`, `HighlightsModal.tsx`, `InspectorPanel.tsx`, `App.tsx`):**
    - **Separater Highlight-Export (`export_highlight_standalone` & `save_highlight_preview_to_export`):** Im Highlights-Fenster kann das Highlight-Video jetzt direkt separat in voller 1080p-Qualität (`Separat exportieren (1080p)`) in den Projekt-Export-Ordner gerendert werden – oder die bereits gerenderte Vorschau per 1 Klick (`Vorschau übernehmen`) ohne Neurendering direkt in den Export-Ordner kopiert werden.
    - **Inspektor-Auswahl abwählen:** Oben in den Schnitt-/RedZone-/Folgen-Details gibt es jetzt die Leiste **„← Alle Schnitte“ / „Abwählen (Esc)“** sowie den globalen `Esc`-Shortcut, um sofort zur kompletten Cut-Übersicht zurückzukehren.
27. **Version 0.9.3 – Auto-Updater-Fixes (BOM-freie `latest.json`, 5-Min.- & Fokus-Check) + „Nach Updates suchen“-Button im System-Tab (`SetupCheckModal.tsx`, `updater.ts`, `App.tsx`, `release-local.ps1`):**
    - `release-local.ps1` schreibt `latest.json` nun strikt als UTF-8 **ohne BOM** (PowerShell 5.1 `Set-Content -Encoding UTF8` hatte ein BOM geschrieben, das `serde_json` im Tauri-Updater blockiert).
    - Hintergrund-Update-Prüfung auf alle **5 Minuten** sowie bei **Fenster-Fokus** (ab 2 Min. Abstand) verkürzt, damit Updates auch bei länger geöffnetem Tafelcut sofort auftauchen.
    - Neuer **„Nach Updates suchen“**-Button (inkl. direktem Installieren-Button & Statusanzeige) direkt im System-Modal (`SetupCheckModal.tsx`).
28. **Version 0.9.4 – Schlanker ~7-MB-Installer & einmaliger FFmpeg-Download im Ein-Klick-Setup (`tauri.conf.json`, `system_check.rs`, `release-local.ps1`, `release.yml`):**
    - `ffmpeg.exe` & `ffprobe.exe` werden nicht mehr in jeden Update-Installer eingebacken (Installer schrumpft von ~178 MB auf wenige MB → Sekunden-Upload & Sekunden-Update).
    - `ensure_ffmpeg_available_for_setup()` lädt auf neuen PCs beim Ein-Klick-Setup einmalig `ffmpeg-release-essentials.zip` direkt per HTTP-Stream nach `%APPDATA%\Tafelcut\bin\` (überlebt alle künftigen App-Updates dauerhaft).
29. **Version 0.9.5 – Bugfix Blackscreen beim Timeline-Zoom & funktionierendes `Strg+Mausrad` (`TimelineContainer.tsx`, `WaveformCanvas.tsx`):**
    - **Vollständige Viewport-Virtualisierung** für Schnitt-Pins, Seam-Lines, Cut-Blöcke, Merge-Buttons, Red Zones & Folgen-Marker + `O(1)` Pin-Map statt `O(N²)`.
    - **WebView2-GPU-Schutz:** Dynamisches Zoom-Limit (`timelineWidthPx <= 120.000 px`), logarithmischer Zoom-Slider (`0..100`) und Canvas-DPR-Begrenzung (`<= 1.5`) verhindern zuverlässig den WebView2-GPU-Compositor-Crash (schwarzes Fenster) bei langen 4h+-Aufnahmen.
    - **Natives `{ passive: false }` Wheel-Event:** `Strg + Mausrad` blockiert jetzt zuverlässig den Browser-Zoom und zoomt stattdessen flüssig auf den Mauszeiger in der Timeline.
30. **Version 0.9.6 – Echter Virtueller NLE-Viewport (kein Scrollbar-Blackscreen mehr), graue „Vorgemerkt“-Spur, getrennte Schnitt-Übersicht & reines Horizontal-Scrollen (`TimelineContainer.tsx`, `WaveformCanvas.tsx`, `TranscriptTrack.tsx`, `InspectorPanel.tsx`):**
    - **Virtueller Viewport + eigene 16-px-Scrollleiste:** Kein DOM-Container wird jemals breiter als `viewportWidth` (kein `position: sticky`-Canvas über 100.000+ px) → WebView2-GPU-Blackscreens am Ende der Scrollleiste sind physikalisch ausgeschlossen.
    - **Reines Horizontal-Mausrad:** Mausrad über der Timeline scrollt ausschließlich links ↔ rechts (nie gleichzeitig hoch/runter); `Strg+Mausrad` zoomt auf den Mauszeiger.
    - **Neue „Vorgemerkt“-Spur (graue Pins) über den roten Schnitt-Pins:** Zeigt alle deaktivierten/vorgemerkten Schnitte in der Kompakt-Ansicht mit 1-Klick-`+`-Aktivierung.
    - **Inspektor-Übersicht unterteilt:** Klare Trennung zwischen **Aktiviert** und **Deaktiviert / Vorgemerkt** jeweils mit direktem An/Aus-Button.

---

## 6. Offene To-dos / Mögliche nächste Schritte
- End-to-End-Laufzeitprüfung mit einer echten 4-Spur-OBS-MKV-Aufnahme (2–4 h) auf RTX 3070 Ti (8 GB) und RTX 3060 (12 GB).
- Optionale Sprecher-Filterung/Farbcodierung in der Transkript-Spur der Timeline.
- Manuelles Nachjustieren der Folgen-Grenzen direkt per Ziehen der violetten Trennlinien mit Live-Rückrechnung im geöffneten Export-Studio.
