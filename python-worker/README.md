# Tafelcut v2 – Python-Analyse-Worker

Modulare, strikt sequenzielle Analyse-Pipeline in isolierten Sub-Prozessen, sodass GPU-VRAM (CUDA / ONNX / Ollama) nach jeder Stufe vom Betriebssystem zu 100 % freigegeben wird (sicher für GPUs mit 8 GB VRAM wie RTX 3070 Ti).

## Einrichtung unter Windows (NVIDIA GPU)

1. **Python 3.11** (64-Bit) installieren (z. B. von python.org, nicht den Microsoft-Store-Stub).
2. Virtuelle Umgebung im Ordner `python-worker` anlegen:
   ```powershell
   cd python-worker
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```
3. PyTorch mit CUDA 12.x installieren:
   ```powershell
   pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
   ```
4. Worker-Abhängigkeiten installieren:
   ```powershell
   pip install -r requirements.txt
   ```
5. Sicherstellen, dass `ffmpeg`, `ffprobe` und `ollama` (`ollama serve`) im System verfügbar sind.

## Pipeline-Stufen (jeweils eigener Sub-Prozess)

1. `stage1_inspect_proxy.py`: `ffprobe`-Spur-Analyse, 60s-Differenz-Check gegen OBS-Routing-Duplikate, NVENC-720p-Proxy + Original-Wellenform.
2. `stage2_vocal_sep.py`: Automatische Vocal-Separation (`audio-separator` mit `UVR-MDX-NET-Inst_HQ_3.onnx`, `output_single_stem="Vocals"`) -> `16kHz Mono WAV` + Stimmen-Wellenform.
3. `stage3_vad_whisper.py`: Silero VAD (konfigurierbares Pre-/Post-Padding, Standard 250 ms / 350 ms) + `faster-whisper` inkl. Wort-Timestamps & RMS-dBFS.
4. `stage4_text_llm.py`: Überlappende 10-Minuten-Chunks (45s Overlap an Sprechpausen getrennt) über `http://localhost:11434/api/chat` (`"think": false`, JSON-Output) mit nativem multimodalem Qwen 3.5 (`qwen3.5:4b` oder `qwen3.5:9b`).
5. `stage5_visual_check.py`: 3-stufiger Bild-Kontext-Trigger (Trigger A: Pause > X s, Trigger B: `needs_visual_check`, OpenCV Frame-Diff mit 0 VRAM Vorfilter, danach dieselbe geladene Qwen-3.5-Instanz mit `"think": false` ohne Modellwechsel).
6. `stage6_episode_split.py`: Organisches Folgen-Splitting über das lokale Qwen-3.5-Modell (`"think": false`) mit finalem Entladen via `keep_alive: 0` am Ende der Analyse.
