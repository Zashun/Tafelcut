export type ModelProfileId = 'turbo' | 'quality' | 'custom';

export interface ModelSelection {
  profile: ModelProfileId;
  whisperModel: string;
  textModel: string;
  visionModel: string;
}

export const MODEL_PROFILES: Record<Exclude<ModelProfileId, 'custom'>, ModelSelection> = {
  turbo: {
    profile: 'turbo',
    whisperModel: 'small',
    textModel: 'qwen3.5:4b',
    visionModel: 'qwen3.5:4b',
  },
  quality: {
    profile: 'quality',
    whisperModel: 'large-v3-turbo',
    textModel: 'qwen3.5:9b',
    visionModel: 'qwen3.5:9b',
  },
};

export interface AudioTrackInfo {
  index: number;
  streamIndex: number;
  codec: string;
  channels: number;
  sampleRate: number;
  language?: string;
  title?: string;
  averageDb: number;
  peakDb: number;
  noiseFloorDb: number;
  silencePercent: number;
  speechRatio?: number;
  isDuplicate: boolean;
  duplicateOf?: number;
  isMixSum: boolean;
  role: 'mic' | 'game' | 'mixed' | 'duplicate' | 'unknown';
  humanSummary: string;
  speakerName?: string;
}

export type VocalIsolationMode = 'mdx_fast' | 'mdx_hq' | 'turbo_filter';

export type AudioSafeguardSensitivity = 'sensitive' | 'auto' | 'relaxed';

export type CutPresetId = 'gentle' | 'balanced' | 'tight';

export interface AnalysisStageSelection {
  vocalSeparation: boolean;
  transcription: boolean;
  textContext: boolean;
  visualCheck: boolean;
  episodeSplit?: boolean;
  forceReTranscribe: boolean;
}

export interface CacheStats {
  totalBytes: number;
  inactiveBytes: number;
  folderCount: number;
  inactiveFolderCount: number;
  cachePath: string;
}

export interface CacheCleanupResult {
  removedFolders: number;
  freedBytes: number;
  remainingBytes: number;
}

export interface AnalysisConfig {
  minPauseSec: number;
  visualPauseTriggerSec: number;
  prePaddingMs: number;
  postPaddingMs: number;
  cutPreset?: CutPresetId;
  gameContext?: string;
  removePauses?: boolean;
  removeOffTopic: boolean;
  minOffTopicSec?: number;
  removePrivateTalk: boolean;
  detectMenuAfk: boolean;
  removeTechIssues?: boolean;
  removeRepetitions?: boolean;
  protectTutorials?: boolean;
  protectIngameActivities?: boolean;
  protectShortBanter?: boolean;
  autoVocalSeparation: boolean;
  vocalIsolationMode: VocalIsolationMode;
  audioEnergySafeguardEnabled: boolean;
  audioEnergySensitivity?: AudioSafeguardSensitivity;
  audioEnergyThresholdDb: number;
  visualConfidenceThreshold: number;
  selectedAudioTrackIndex: number | null;
  selectedVoiceTrackIndices: number[];
  trackSpeakerNames: Record<string, string>;
  trackNeedsVocalIsolation: Record<string, boolean>;
  enabledStages?: AnalysisStageSelection;
  customPrompt: string;
  models: ModelSelection;
}

export type CutCategory =
  | 'pause'
  | 'off_topic'
  | 'private_talk'
  | 'inventory_menu'
  | 'afk_loading'
  | 'tech_issue'
  | 'repetition'
  | 'manual';

export interface CutSegment {
  id: string;
  start: number;
  end: number;
  category: CutCategory;
  source: 'ai' | 'manual';
  enabled: boolean;
  confidence: number;
  reason: string;
  transcriptExcerpt?: string;
  needsVisualCheck?: boolean;
  visualCheckMethod?: 'none' | 'opencv_static' | 'vision_llm';
  presetTier?: CutPresetId;
  userOverride?: boolean;
  visualKept?: boolean;
  reviewed?: boolean;
  rawStart?: number;
  rawEnd?: number;
  collapsedByPadding?: boolean;
  keyframePath?: string;
  keyframeDataUrl?: string;
}

export interface RedZone {
  id: string;
  start: number;
  end: number;
  label: string;
}

export interface EpisodeSplit {
  id: string;
  time: number;
  title: string;
  reason: string;
  source: 'ai' | 'manual';
}

export type HighlightFormat = 'landscape' | 'vertical';

export interface HighlightClip {
  id: string;
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
  selected: boolean;
  peakDb?: number;
  motionScore?: number;
  transcriptExcerpt?: string;
}

export interface HighlightConfig {
  maxDurationSec: number;
  smoothTransitions: boolean;
  shakeOnPeaks: boolean;
  verticalTextLine1: string;
  verticalTextLine2: string;
  previewFormat: HighlightFormat;
}

export interface HighlightPreviewState {
  videoPath: string;
  format: HighlightFormat;
  title: string;
  updatedAtMs: number;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  probability?: number;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  rmsDb: number;
  pauseBeforeSec: number;
  words: TranscriptWord[];
  speaker?: string;
  trackIndex?: number;
}

export interface WaveformData {
  sampleRateHz: number;
  durationSec: number;
  originalPeaks: number[];
  isolatedVocalsPeaks: number[];
}

export type ExportPresetId =
  | 'hevc_max_quality'
  | 'capcut_desktop'
  | 'stream_copy'
  | 'custom';

export type VideoCodecId = 'hevc_nvenc' | 'h264_nvenc' | 'av1_nvenc' | 'copy';
export type ContainerFormat = 'mp4' | 'mkv' | 'mov';
export type RateControlMode = 'cqp' | 'vbr' | 'cbr';
export type AudioHandlingMode = 'keep_all' | 'stereo_mixdown' | 'separate_wavs';

export type EpisodeSplitMode = 'by_count' | 'by_duration';

export interface ExportConfig {
  mode: 'single' | 'episodes';
  episodeSplitMode: EpisodeSplitMode;
  desiredEpisodeCount: number;
  targetEpisodeMin: number;
  episodeToleranceMin: number;
  preset: ExportPresetId;
  videoCodec: VideoCodecId;
  container: ContainerFormat;
  rateControl: RateControlMode;
  cqpValue: number;
  targetBitrateMbps: number;
  maxBitrateMbps: number;
  audioHandling: AudioHandlingMode;
  exportAudioTrackIndex?: number | null;
  outputDir: string;
  filenameTemplate: string;
  alsoExportFcpxml: boolean;
  alsoExportEdl: boolean;
  exportHighlightLandscape: boolean;
  exportHighlightVertical: boolean;
}

export interface ProjectState {
  version: string;
  id: string;
  name: string;
  isDemo: boolean;
  sourceVideoPath: string;
  proxyVideoPath: string | null;
  isolatedVocalsPath: string | null;
  projectFilePath: string | null;
  durationSec: number;
  fps: number;
  width: number;
  height: number;
  videoBitrateKbps: number;
  createdAt: string;
  updatedAt: string;
  audioTracks: AudioTrackInfo[];
  analysisConfig: AnalysisConfig;
  cuts: CutSegment[];
  redZones: RedZone[];
  episodeSplits: EpisodeSplit[];
  highlights?: HighlightClip[];
  highlightConfig?: HighlightConfig;
  transcript: TranscriptSegment[];
  waveform: WaveformData;
  exportConfig: ExportConfig;
}

export interface TrackPreset {
  voiceTrackIndices: number[];
  speakerNames: Record<string, string>;
  trackNeedsVocalIsolation?: Record<string, boolean>;
}

export interface AppSettings {
  firstRunCompleted: boolean;
  preferredModels: ModelSelection;
  defaultOutputDir: string;
  autoBackgroundProxyForMp4: boolean;
  trackPresets: Record<string, TrackPreset>;
}

export interface SystemCheckResult {
  ollamaReachable: boolean;
  ollamaUrl: string;
  installedOllamaModels: string[];
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  nvencAvailable: boolean;
  nvencEncoders: string[];
  gpuName: string | null;
  gpuVramMb: number | null;
  vramSafeLimitMb: number;
  pythonAvailable: boolean;
  pythonPath: string | null;
  pythonError: string | null;
  workerScriptAvailable: boolean;
  workerPackagesReady: boolean;
  missingPythonPackages: string[];
}

export interface AnalysisProgressEvent {
  stage: number;
  totalStages: number;
  stageName: string;
  percent: number;
  stagePercent?: number;
  etaSec?: number;
  totalEtaSec?: number;
  message: string;
  diaryEntry?: string;
  diaryKind?: 'info' | 'success' | 'cut' | 'warning';
  status: 'running' | 'completed' | 'cancelled' | 'error';
  vramHintMb?: number;
  resultPayload?: Partial<ProjectState>;
}

export interface ActivityLogItem {
  id: string;
  timestamp: string;
  stage: number;
  text: string;
  kind: 'info' | 'success' | 'cut' | 'warning';
}

export interface ExportProgressEvent {
  currentEpisode: number;
  totalEpisodes: number;
  episodeName: string;
  percent: number;
  speed?: string;
  message: string;
  status: 'running' | 'completed' | 'cancelled' | 'error';
  outputFiles?: string[];
}

export interface OllamaPullProgressEvent {
  model: string;
  status: string;
  completedBytes: number;
  totalBytes: number;
  percent: number;
  done: boolean;
  error?: string;
}

export interface EpisodeSizeEstimate {
  episodeIndex: number;
  title: string;
  filename: string;
  netDurationSec: number;
  estimatedBytes: number;
}

export interface SizeEstimateResult {
  method: 'exact_bitrate' | 'cqp_probe_samples' | 'heuristic';
  estimatedVideoKbps: number;
  estimatedAudioKbps: number;
  episodes: EpisodeSizeEstimate[];
  totalBytes: number;
  sampleDetails?: string;
}

export interface MediaLoadProgressEvent {
  stage: string;
  percent: number;
  message: string;
  status: 'running' | 'completed' | 'error';
  error?: string;
}

export interface ProxyProgressEvent {
  projectId: string;
  percent: number;
  speed?: string;
  message: string;
  status: 'running' | 'completed' | 'cancelled' | 'error';
  proxyPath?: string;
  error?: string;
}

export interface PythonSetupProgressEvent {
  step: string;
  percent: number;
  message: string;
  logLine?: string;
  status: 'running' | 'completed' | 'error';
  error?: string;
}

export type TimelineTool = 'select' | 'razor' | 'redzone' | 'episode';

export type SelectedEntity =
  | { type: 'cut'; id: string }
  | { type: 'redzone'; id: string }
  | { type: 'episode'; id: string }
  | null;

export const DEFAULT_ANALYSIS_STAGES: AnalysisStageSelection = {
  vocalSeparation: true,
  transcription: true,
  textContext: true,
  visualCheck: true,
  episodeSplit: false,
  forceReTranscribe: false,
};

export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  minPauseSec: 3.5,
  visualPauseTriggerSec: 8,
  prePaddingMs: 300,
  postPaddingMs: 400,
  cutPreset: 'balanced',
  gameContext: '',
  removePauses: true,
  removeOffTopic: true,
  minOffTopicSec: 12,
  removePrivateTalk: true,
  detectMenuAfk: true,
  removeTechIssues: true,
  removeRepetitions: true,
  protectTutorials: true,
  protectIngameActivities: true,
  protectShortBanter: true,
  autoVocalSeparation: true,
  vocalIsolationMode: 'mdx_fast',
  audioEnergySafeguardEnabled: true,
  audioEnergySensitivity: 'auto',
  audioEnergyThresholdDb: -32,
  visualConfidenceThreshold: 80,
  selectedAudioTrackIndex: null,
  selectedVoiceTrackIndices: [],
  trackSpeakerNames: {},
  trackNeedsVocalIsolation: {},
  enabledStages: { ...DEFAULT_ANALYSIS_STAGES },
  customPrompt: '',
  models: { ...MODEL_PROFILES.turbo },
};

export const DEFAULT_HIGHLIGHT_CONFIG: HighlightConfig = {
  maxDurationSec: 60,
  smoothTransitions: true,
  shakeOnPeaks: false,
  verticalTextLine1: 'Neues Video Online auf YouTube',
  verticalTextLine2: '@Tafelschnulzen',
  previewFormat: 'vertical',
};

export const DEFAULT_EXPORT_CONFIG: ExportConfig = {
  mode: 'episodes',
  episodeSplitMode: 'by_count',
  desiredEpisodeCount: 2,
  targetEpisodeMin: 30,
  episodeToleranceMin: 5,
  preset: 'hevc_max_quality',
  videoCodec: 'hevc_nvenc',
  container: 'mp4',
  rateControl: 'cqp',
  cqpValue: 23,
  targetBitrateMbps: 18,
  maxBitrateMbps: 26,
  audioHandling: 'keep_all',
  exportAudioTrackIndex: null,
  outputDir: 'C:\\Videos\\Tafelcut_Exports',
  filenameTemplate: '{Projekt}_Folge_{01}',
  alsoExportFcpxml: false,
  alsoExportEdl: false,
  exportHighlightLandscape: false,
  exportHighlightVertical: false,
};
