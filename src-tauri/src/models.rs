use std::collections::HashMap;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSelection {
    pub profile: String,
    pub whisper_model: String,
    pub text_model: String,
    pub vision_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackInfo {
    pub index: u32,
    pub stream_index: u32,
    pub codec: String,
    pub channels: u32,
    pub sample_rate: u32,
    pub language: Option<String>,
    pub title: Option<String>,
    pub average_db: f64,
    #[serde(default)]
    pub peak_db: f64,
    pub noise_floor_db: f64,
    #[serde(default)]
    pub silence_percent: f64,
    #[serde(default)]
    pub speech_ratio: Option<f64>,
    pub is_duplicate: bool,
    pub duplicate_of: Option<u32>,
    #[serde(default)]
    pub is_mix_sum: bool,
    pub role: String,
    #[serde(default)]
    pub human_summary: String,
    #[serde(default)]
    pub speaker_name: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_audio_energy_threshold_db() -> f64 {
    -32.0
}

fn default_audio_energy_sensitivity() -> String {
    "auto".to_string()
}

fn default_vocal_isolation_mode() -> String {
    "mdx_fast".to_string()
}

fn default_cut_preset() -> String {
    "balanced".to_string()
}

fn default_min_off_topic_sec() -> f64 {
    12.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisStageSelection {
    #[serde(default = "default_true")]
    pub vocal_separation: bool,
    #[serde(default = "default_true")]
    pub transcription: bool,
    #[serde(default = "default_true")]
    pub text_context: bool,
    #[serde(default = "default_true")]
    pub visual_check: bool,
    #[serde(default)]
    pub episode_split: bool,
    #[serde(default)]
    pub force_re_transcribe: bool,
}

impl Default for AnalysisStageSelection {
    fn default() -> Self {
        Self {
            vocal_separation: true,
            transcription: true,
            text_context: true,
            visual_check: true,
            episode_split: false,
            force_re_transcribe: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub total_bytes: u64,
    pub inactive_bytes: u64,
    pub folder_count: u32,
    pub inactive_folder_count: u32,
    pub cache_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheCleanupResult {
    pub removed_folders: u32,
    pub freed_bytes: u64,
    pub remaining_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisConfig {
    pub min_pause_sec: f64,
    pub visual_pause_trigger_sec: f64,
    pub pre_padding_ms: u32,
    pub post_padding_ms: u32,
    #[serde(default = "default_cut_preset")]
    pub cut_preset: String,
    #[serde(default)]
    pub game_context: String,
    #[serde(default = "default_true")]
    pub remove_pauses: bool,
    pub remove_off_topic: bool,
    #[serde(default = "default_min_off_topic_sec")]
    pub min_off_topic_sec: f64,
    pub remove_private_talk: bool,
    pub detect_menu_afk: bool,
    #[serde(default = "default_true")]
    pub remove_tech_issues: bool,
    #[serde(default = "default_true")]
    pub remove_repetitions: bool,
    #[serde(default = "default_true")]
    pub protect_tutorials: bool,
    #[serde(default = "default_true")]
    pub protect_ingame_activities: bool,
    #[serde(default = "default_true")]
    pub protect_short_banter: bool,
    pub auto_vocal_separation: bool,
    #[serde(default = "default_vocal_isolation_mode")]
    pub vocal_isolation_mode: String,
    #[serde(default = "default_true")]
    pub audio_energy_safeguard_enabled: bool,
    #[serde(default = "default_audio_energy_sensitivity")]
    pub audio_energy_sensitivity: String,
    #[serde(default = "default_audio_energy_threshold_db")]
    pub audio_energy_threshold_db: f64,
    pub visual_confidence_threshold: f64,
    pub selected_audio_track_index: Option<u32>,
    #[serde(default)]
    pub selected_voice_track_indices: Vec<u32>,
    #[serde(default)]
    pub track_speaker_names: HashMap<String, String>,
    #[serde(default)]
    pub track_needs_vocal_isolation: HashMap<String, bool>,
    #[serde(default)]
    pub enabled_stages: AnalysisStageSelection,
    pub custom_prompt: String,
    pub models: ModelSelection,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutSegment {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub category: String,
    pub source: String,
    pub enabled: bool,
    pub confidence: f64,
    pub reason: String,
    pub transcript_excerpt: Option<String>,
    pub needs_visual_check: Option<bool>,
    pub visual_check_method: Option<String>,
    #[serde(default)]
    pub preset_tier: Option<String>,
    #[serde(default)]
    pub user_override: Option<bool>,
    #[serde(default)]
    pub visual_kept: Option<bool>,
    #[serde(default)]
    pub reviewed: Option<bool>,
    #[serde(default)]
    pub raw_start: Option<f64>,
    #[serde(default)]
    pub raw_end: Option<f64>,
    #[serde(default)]
    pub collapsed_by_padding: Option<bool>,
    pub keyframe_path: Option<String>,
    pub keyframe_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedZone {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSplit {
    pub id: String,
    pub time: f64,
    pub title: String,
    pub reason: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightClip {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub title: String,
    pub reason: String,
    pub score: f64,
    pub selected: bool,
    #[serde(default)]
    pub peak_db: Option<f64>,
    #[serde(default)]
    pub motion_score: Option<f64>,
    #[serde(default)]
    pub transcript_excerpt: Option<String>,
}

fn default_highlight_max_sec() -> u32 {
    60
}

fn default_vertical_line1() -> String {
    "Neues Video Online auf YouTube".to_string()
}

fn default_vertical_line2() -> String {
    "@Tafelschnulzen".to_string()
}

fn default_preview_format() -> String {
    "vertical".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightConfig {
    #[serde(default = "default_highlight_max_sec")]
    pub max_duration_sec: u32,
    #[serde(default = "default_true")]
    pub smooth_transitions: bool,
    #[serde(default)]
    pub shake_on_peaks: bool,
    #[serde(default = "default_vertical_line1")]
    pub vertical_text_line1: String,
    #[serde(default = "default_vertical_line2")]
    pub vertical_text_line2: String,
    #[serde(default = "default_preview_format")]
    pub preview_format: String,
}

impl Default for HighlightConfig {
    fn default() -> Self {
        Self {
            max_duration_sec: default_highlight_max_sec(),
            smooth_transitions: true,
            shake_on_peaks: false,
            vertical_text_line1: default_vertical_line1(),
            vertical_text_line2: default_vertical_line2(),
            preview_format: default_preview_format(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightPreviewState {
    pub video_path: String,
    pub format: String,
    pub title: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
    pub probability: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub rms_db: f64,
    pub pause_before_sec: f64,
    pub words: Vec<TranscriptWord>,
    #[serde(default)]
    pub speaker: Option<String>,
    #[serde(default)]
    pub track_index: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformData {
    pub sample_rate_hz: f64,
    pub duration_sec: f64,
    pub original_peaks: Vec<f64>,
    pub isolated_vocals_peaks: Vec<f64>,
}

fn default_episode_split_mode() -> String {
    "by_count".to_string()
}

fn default_desired_episode_count() -> u32 {
    2
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConfig {
    pub mode: String,
    #[serde(default = "default_episode_split_mode")]
    pub episode_split_mode: String,
    #[serde(default = "default_desired_episode_count")]
    pub desired_episode_count: u32,
    pub target_episode_min: u32,
    pub episode_tolerance_min: u32,
    pub preset: String,
    pub video_codec: String,
    pub container: String,
    pub rate_control: String,
    pub cqp_value: u32,
    pub target_bitrate_mbps: u32,
    pub max_bitrate_mbps: u32,
    pub audio_handling: String,
    #[serde(default)]
    pub export_audio_track_index: Option<u32>,
    pub output_dir: String,
    pub filename_template: String,
    pub also_export_fcpxml: bool,
    pub also_export_edl: bool,
    #[serde(default)]
    pub export_highlight_landscape: bool,
    #[serde(default)]
    pub export_highlight_vertical: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub version: String,
    pub id: String,
    pub name: String,
    pub is_demo: bool,
    pub source_video_path: String,
    pub proxy_video_path: Option<String>,
    pub isolated_vocals_path: Option<String>,
    pub project_file_path: Option<String>,
    pub duration_sec: f64,
    pub fps: f64,
    pub width: u32,
    pub height: u32,
    pub video_bitrate_kbps: u64,
    pub created_at: String,
    pub updated_at: String,
    pub audio_tracks: Vec<AudioTrackInfo>,
    pub analysis_config: AnalysisConfig,
    pub cuts: Vec<CutSegment>,
    pub red_zones: Vec<RedZone>,
    pub episode_splits: Vec<EpisodeSplit>,
    #[serde(default)]
    pub highlights: Vec<HighlightClip>,
    #[serde(default)]
    pub highlight_config: HighlightConfig,
    pub transcript: Vec<TranscriptSegment>,
    pub waveform: WaveformData,
    pub export_config: ExportConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackPreset {
    #[serde(default)]
    pub voice_track_indices: Vec<u32>,
    #[serde(default)]
    pub speaker_names: HashMap<String, String>,
    #[serde(default)]
    pub track_needs_vocal_isolation: HashMap<String, bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub first_run_completed: bool,
    pub preferred_models: ModelSelection,
    pub default_output_dir: String,
    #[serde(default)]
    pub auto_background_proxy_for_mp4: bool,
    #[serde(default)]
    pub track_presets: HashMap<String, TrackPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemCheckResult {
    pub ollama_reachable: bool,
    pub ollama_url: String,
    pub installed_ollama_models: Vec<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_version: Option<String>,
    pub nvenc_available: bool,
    pub nvenc_encoders: Vec<String>,
    pub gpu_name: Option<String>,
    pub gpu_vram_mb: Option<u64>,
    pub vram_safe_limit_mb: u64,
    pub python_available: bool,
    pub python_path: Option<String>,
    pub python_error: Option<String>,
    pub worker_script_available: bool,
    pub worker_packages_ready: bool,
    pub missing_python_packages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisProgressEvent {
    pub stage: u32,
    pub total_stages: u32,
    pub stage_name: String,
    pub percent: u32,
    #[serde(default)]
    pub stage_percent: Option<u32>,
    #[serde(default)]
    pub eta_sec: Option<u32>,
    #[serde(default)]
    pub total_eta_sec: Option<u32>,
    pub message: String,
    #[serde(default)]
    pub diary_entry: Option<String>,
    #[serde(default)]
    pub diary_kind: Option<String>,
    pub status: String,
    pub vram_hint_mb: Option<u64>,
    pub result_payload: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub current_episode: u32,
    pub total_episodes: u32,
    pub episode_name: String,
    pub percent: u32,
    pub speed: Option<String>,
    pub message: String,
    pub status: String,
    pub output_files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaPullProgressEvent {
    pub model: String,
    pub status: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub percent: u32,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSizeEstimate {
    pub episode_index: u32,
    pub title: String,
    pub filename: String,
    pub net_duration_sec: f64,
    pub estimated_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeEstimateResult {
    pub method: String,
    pub estimated_video_kbps: u64,
    pub estimated_audio_kbps: u64,
    pub episodes: Vec<EpisodeSizeEstimate>,
    pub total_bytes: u64,
    pub sample_details: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLoadProgressEvent {
    pub stage: String,
    pub percent: u32,
    pub message: String,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyProgressEvent {
    pub project_id: String,
    pub percent: u32,
    pub speed: Option<String>,
    pub message: String,
    pub status: String,
    pub proxy_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PythonSetupProgressEvent {
    pub step: String,
    pub percent: u32,
    pub message: String,
    pub log_line: Option<String>,
    pub status: String,
    pub error: Option<String>,
}
