import type { Skin } from './themes';
import { invoke } from '@tauri-apps/api/core';

export type Theme = 'dark' | 'light' | 'system';
export type RetentionApproval = {
  confirmed_audit_retention?: boolean;
  confirmed_performance_retention?: [number, number];
};
export type Settings = {
  appearance: {skin: Skin; expo: Theme; night: Theme};
  theme: Theme; interval: number; retention: number; paused: boolean; animations: boolean;
  background: boolean; minimize_to_tray: boolean; close_to_tray: boolean;
  record_games: boolean;
  notify_disk: boolean; notify_resources: boolean; notify_temperature: boolean;
  audit_retention: number;
};
export type LoginStartup = 'off' | 'current' | 'other';
export type PreviousRun = {
  version: string; pid: number; started: number; observed: number | null;
  window: 'visible' | 'minimized' | 'hidden' | null; sampling: boolean | null;
  exiting: number | null; finished: number | null;
};
export type Volume = { name: string; mount: string; kind: string; total: number; free: number; io: {read_per_second: number | null; write_per_second: number | null; active_percent: number | null} };
export type Adapter = { name: string; addresses: string[]; rx: number; tx: number; down: number | null; up: number | null };
export type Snapshot = {
  sampling_period: number;
  at: number; cpu: number | null; cpu_name: string | null; cores: number | null; threads: number;
  mhz: number | null; used: number; available: number; total: number; uptime: number;
  commit: number | null; commit_limit: number | null;
  volumes: Volume[]; adapters: Adapter[];
};
export type Temperature = {at:number; degrees:number; device:string};
export type RecycleScan = {batch:number; limited:boolean; items:{name:string; original:string|null; bytes:number|null; deleted:number|null; can_delete:boolean}[]};
export type RecycleResult = {name:string; deleted:boolean; detail:string}[];
export type Overview = {
  warmingUp: boolean;
  host: { name: string; os: string; version: string; system_drive: string | null }; sample: Snapshot | null; storageWarning: string | null;
  notices: {disk:string[]; cpu:number|null; memory:number|null; temperature:Temperature|null};
  suppressed?: {count: number; names: string[]};
  boost?: {active: boolean; original: string | null};
};
export type Point = { at: number; cpu: number | null; memory: number | null };
export type GamePoint = Point & {
  gap_before?: boolean;
  process_cpu?: number | null; working_set?: number | null;
  cpu_sensor?: {
    at:number; status:Queries['cpu_sensors']['status'];
    hottest:{provider:string;cpu:string;name:string;celsius:number}|null;
  } | null;
  sensor_at?: number | null; gpu_load?: number | null; gpu_temperature?: number | null; temperature_device?: string | null;
};
export type Process = { pid: number; started: number; name: string; cpu: number | null; memory: number; path: string | null; read: number; written: number };
export type ProcessDetails = {path: string|null; account: string|null; signature: Signature|null};
type TcpCounts = {listening:number; established:number};
export type ProcessNetwork = {tcp_v4:TcpCounts|null; tcp_v6:TcpCounts|null; udp_v4:number|null; udp_v6:number|null};
type GameDetection<Id> = {
  catalog_read: boolean; installations: number; matches: {pid: number; started: number; title: string; app_id: Id}[];
};
export type GameProcesses = {processes: Process[]; steam: GameDetection<number>; epic: GameDetection<string>; low_integrity: boolean | null};
export type RecommendationPage = 'processes' | 'memory_processes' | 'hardware' | 'startup' | 'toolbox' | 'cleaner';
export type Recommendation = {action: string; destination?: RecommendationPage};
export type Finding = Recommendation & { name: string; weight: number; score: number | null; status: string; evidence: string; risk: string; reversible: boolean };
export type Observation = Recommendation & {name: string; status: string; evidence: string};
type Capacity = { used: number; total: number } | null;
export type Report = {
  score: number | null; coverage: number; findings: Finding[]; observations?: Observation[];
  capacity?: { at: number; physical: Capacity; commit: Capacity; disk: Capacity };
};
export type Signature = {publisher: string | null; status: 'valid'|'not_found'|'unverified'; source: 'embedded'|'catalog'|null; code: string|null};
export type Startup = { entries: {
  name: string; source: string; target: string; local_shortcut: boolean; exists: boolean | null;
  executable: string | null; activation: string; registry_revision: string | null;
  signature: Signature | null;
}[]; disabled: string[] };
export type ScheduledTask = {
  name: string; path: string; state: string; enabled: boolean | null;
  triggers: {kind: 'boot'|'logon'; enabled: boolean | null}[];
  actions: {
    kind: string; execute: string | null; working_directory: string | null; class_id: string | null;
    executable: string | null; exists: boolean | null; signature: Signature | null;
  }[];
};
export type Software = { name: string; version: string; publisher: string; date: string; location: string; bytes: number | null; source: string; registry_source: string; installer: 'msi' | 'other' | 'unknown'; msi_product: string | null };
type MsiTarget = {product: string; source: string; registry_source: string; name: string; version: string};
export type CleanupGroup = 'temporary' | 'app_cache' | 'browser_cache' | 'logs' | 'installer';
export type ScanProgress = {roots_done: number; roots_total: number; entries_checked: number; candidates: number};
export type Scan = { batch: number | null; files: { id: number; path: string; size: number; modified: number; group: CleanupGroup; source: string }[]; notes: string[]; progress: ScanProgress | null };
export type CleanupMode = 'delete' | 'quarantine';
export type ServiceReading = {name: string; label: string; state: number | null; start_type: number | null; state_error: string | null; config_error: string | null};
export type NetworkCheck = {
  kind: 'loopback_ipv4' | 'loopback_ipv6' | 'gateway_ipv4';
  target: string | null;
} & (
  {status: 'reply'; round_trip_ms: number} | {status: 'timeout' | 'error'; code: number} | {status:'no_gateway'}
  | {status:'local_connection'; elapsed_ms:number; icmp_code:number}
  | {status:'local_connection_error'; code:number|null; icmp_code:number}
);
export type QuarantineRecord = {id: number; at: number; original: string; size: number; available: boolean};
export type RecoveryOverview = {
  boost_original: string | null; boost_error: string | null;
  suppressed: {name:string; pid:number}[]; suppression_error: string | null;
  pending: {batch: number; count: number} | null; files: QuarantineRecord[]; shortcuts: string[];
  startup_registry: {name: string; target: string; revision: string}[]; registry_error: string | null;
  operations: History['operations'];
};
export type CleanResult = { removed: number; skipped: number; isolated: number; results: { path: string; status: string; message: string }[] };
export type OptimizationItem = {
  id: number; rule_id: string; category: string; name: string; target: string; risk: string; effect: string;
  reversible: boolean; safe: boolean; bytes: number;
};
export type RuleCatalog = Record<string, {
  id:string; name:string; category:string; level:'LOW'|'MEDIUM'|'HIGH'|'BLOCKED';
  detection:string; condition:string; parameters:string; rollback:string;
  verification:string; platform:string; requires_admin:boolean;
}>;
export type HighRisk = { files:number[]; pids:number[] };
export type ProtectedGroup = { id:number; rule_id:string; target:string; reason:string; count:number };
export type OptimizationPlan = { batch: number; notes: string[]; items: OptimizationItem[]; rules:RuleCatalog; blocked:ProtectedGroup[] };
export type OptimizationResult = { removed: number; isolated: number; cancelled: number; results: {
  item: OptimizationItem;
  outcome: {status: '成功' | '失败' | '跳过'; detail: string; bytes: number; changed: boolean; audit_error: string | null};
}[] };
export type BoostPlan = {batch: number; rules:RuleCatalog; processes: {pid: number; name: string; memory: number; path: string}[]; power: {id: string | null; name: string | null}};
export type BoostResult = {ended: number; failed: number; power: {requested: boolean; applied: boolean; original: string | null; original_name: string | null; error: string | null}};
export type OneClickPlan = {
  batch: number;
  blocked: ProtectedGroup[];
  rules: RuleCatalog;
  files: {count: number; bytes: number; items: {id:number;path:string;size:number;rule_id:string}[]};
  processes: {pid: number; name: string; memory: number; path: string; recommended: boolean}[];
  notes: string[];
};
export type OperationRecord = {
  id: number; at: number; action: string; target: string; status: string; detail: string;
  before_bytes: number | null;
  file_effect: 'removed' | 'isolated' | null;
  recovery: {id: number; state: 'active' | 'restored' | 'purged' | 'failed' | null} | null;
  shortcut_move: {from: string; to: string} | null;
  rule_id: string | null;
  risk: string | null;
  backup_source: 'registry' | 'shortcut' | 'unknown' | null;
};
type DiagnosticRecord = {
  at: number; report: Report;
  change?: {
    previous_at: number; available_memory: number | null; commit_used: number | null; available_disk: number | null;
  };
};
export type History = { performance: Point[]; diagnostics: DiagnosticRecord[]; operations: OperationRecord[] };
export type HistoryPage = {items: History[keyof History]; next: number | null};
export type GameProfile = {interval: number; notifications: boolean; background_hint: boolean; power_hint: boolean};
export type CatalogGame = {platform: 'Steam' | 'Epic'; title: string; app_id: string};
type GameState = {
  catalog_game: CatalogGame | null;
  active: number | null; active_pid: number | null; profile: GameProfile | null; latest: GamePoint | null;
  active_name: string | null; recording_since: number | null; paused: boolean;
  pending: number; buffer_limit: number;
};
type GameCatalog = {sessions: {id: number; started: number; ended: number | null; process: string; catalog_game: CatalogGame | null; sample_count: number}[]; next: number | null};
export type Tool = 'power' | 'network' | 'dns' | 'sfc' | 'dism' | 'disk' | 'adapters' | 'gpu' | 'nvidia' | 'storage' | 'scheduled' | 'apps' | 'update' | 'update_state' | 'recycle_items';

export type GameRetentionPreview = {
  batch: number;
  review: {previous: number; days: number; sessions: number; samples: number; cutoff: number};
};

export type MemoryModule = {
  locator: string | null; bank: string | null; manufacturer: string | null; part_number: string | null;
  capacity_bytes: number | null; speed_mhz: number | null; configured_mhz: number | null;
  type_code: number | null; memory_type: string | null; form_factor: string | null;
};
export type HardwareProfile = {
  generated_at: number;
  system: { manufacturer: string | null; model: string | null };
  bios: { manufacturer: string | null; version: string | null; date: string | null };
  board: { manufacturer: string | null; product: string | null; version: string | null };
  os: { caption: string | null; version: string | null; build: string | null; architecture: string | null; installed: string | null };
  cpu: { name: string | null; manufacturer: string | null; socket: string | null; cores: number | null; logical: number | null; max_mhz: number | null; l2_kb: number | null; l3_kb: number | null; architecture: string | null };
  memory: { modules: MemoryModule[]; slots: number | null; total_bytes: number | null };
  gpus: { name: string | null; driver_version: string | null; driver_date: string | null; video_processor: string | null; current_width: number | null; current_height: number | null; current_refresh: number | null }[];
  monitors: { manufacturer: string | null; name: string | null; year: number | null; week: number | null }[];
  battery: { present: boolean; name: string | null; designed_mwh: number | null; full_mwh: number | null; charge_percent: number | null; cycle_count: number | null; status: number | null };
  errors: string[];
};
export type CpuBenchmark = { iterations: number; threads: number; single_ms: number; multi_ms: number; single_mops: number; multi_mops: number; scaling: number };
export type MemoryProbe = { size_mb: number; passes: number; errors: number; passed: boolean; test_ms: number; copy_ms: number; bandwidth_gbs: number };
export type StressStatus = { running: boolean; started_at: number; duration_ms: number; workers: number; logical_cpus: number; elapsed_ms: number; remaining_ms: number; stop_requested: boolean };

type Queries = {
  game_retention: number;
  previous_runs: PreviousRun[];
  quarantine_list: QuarantineRecord[];
  recovery_overview: RecoveryOverview;
  startup_inspect: Startup;
  scheduled_startup: {tasks: ScheduledTask[]; incomplete: boolean; source: 'task_scheduler' | 'powershell'};
  maintenance_access: boolean;
  system_info: {computer:string|null; windows:string|null; cpu:string|null; cores:number|null; threads:number; memory_bytes:number};
  service_status: ServiceReading[];
  network_diagnostics: NetworkCheck[];
  window_active: boolean;
  recycle_summary: {count: number; bytes: number};
  recycle_scan: RecycleScan;
  open_recycle_bin: string;
  overview: Overview; processes: Process[]; diagnostics: Report | null; startup: Startup; software: Software[];
  dashboard_activity: {diagnosis: History['diagnostics'][number] | null; operations: OperationRecord[]};
  power_scheme: {id: string; name: string | null};
  settings: Settings; history: History; game_state: GameState; cancel_clean: boolean; cancel_scan: boolean; game_stop: boolean;
  export_history: string;
  login_startup: LoginStartup; game_processes: GameProcesses;
  cpu_sensors: {at:number;status:'ok'|'missing'|'empty'|'denied'|'error';provider:string|null;readings:{cpu:string;name:string;celsius:number}[]};
  gpu_sensors: {luid:string;physical_index:number;name:string;temperature_c:number | null;memory_clock_mhz:number | null}[];
  hardware_profile: HardwareProfile;
  cpu_benchmark: CpuBenchmark;
  stress_status: StressStatus;
  tray_ready: boolean;
  optimize_preview: OptimizationPlan;
  one_click_preview: OneClickPlan;
  restore_suppressed: {restored: number; failed: number; remaining: number};
  boost_preview: BoostPlan;
  boost_restore: {restored: boolean; scheme: string | null; name: string | null};
};
type Actions = {
  cancel_diagnosis: [{id: number}, boolean];
  preview_game_retention: [{days: number}, GameRetentionPreview];
  set_game_retention: [{batch: number; confirmed: boolean}, number];
  memory_probe: [{size_mb: number}, MemoryProbe];
  stress_start: [{duration_secs: number; workers?: number; confirmed: boolean}, StressStatus];
  stress_stop: [{started_at: number}, StressStatus];
  open_task_scheduler: [{confirmed: boolean}, string];
  save_feedback: [{details: string}, string];
  open_project_page: [{page: 'release' | 'feedback'}, boolean];
  process_details: [{pid:number; started:number}, ProcessDetails];
  process_network: [{pid:number; started:number}, ProcessNetwork];
  open_process_location: [{pid:number; started:number}, string];
  open_startup_location: [{source:string; name:string; executable:string}, string];
  open_install_location: [{location: string}, string];
  verify_msi_uninstall: [MsiTarget, boolean];
  uninstall_msi: [MsiTarget & {confirmed: boolean}, string];
  save_settings: [{value: Settings} & RetentionApproval, Settings];
  history_page: [{section:keyof History;before?:number}, HistoryPage];
  set_login_startup: [{enabled: boolean}, LoginStartup];
  clean: [{batch: number; ids: number[]; confirmed: boolean; mode?: CleanupMode}, CleanResult];
  quarantine_manage: [{id: number; purge: boolean; confirmed: boolean}, string];
  scan: [{group?: CleanupGroup}, Scan];
  discard_cleanup_preview: [{batch: number}, string];
  optimize_run: [{batch: number; ids: number[]; confirmed: boolean; mode: CleanupMode; high_risk?: HighRisk}, OptimizationResult];
  optimize_cancel: [{batch: number}, boolean];
  one_click_run: [{batch: number; pids: number[]; files: number[]; mode: 'end' | 'suppress'; confirmed: boolean; high_risk?: HighRisk}, OptimizationResult];
  boost_run: [{batch: number; pids: number[]; power: boolean; confirmed: boolean; high_risk?: HighRisk}, BoostResult];
  shortcut: [{name: string; restore: boolean; confirmed: boolean}, string];
  startup_run: [{name: string; revision: string; restore: boolean; confirmed: boolean}, string];
  end_process: [{pid: number; started: number; confirmed: boolean}, string];
  tool: [{tool: Tool; confirmed: boolean; stream?:string}, string];
  run_elevated: [{tool: Tool; confirmed: boolean}, string];
  recycle_delete: [{batch:number; ids:number[]; confirmed:boolean}, RecycleResult];
  game_start: [{pid: number; started?: number}, number];
  game_catalog: [{before?: number}, GameCatalog];
  game_samples: [{id: number}, GamePoint[]];
  game_sample_page: [{id: number; before?: number}, {samples: GamePoint[]; next: number | null}];
  game_profile: [{pid: number; started: number}, GameProfile | null];
  save_game_profile: [{pid: number; started: number; profile: GameProfile}, GameProfile];
};
export function api<K extends keyof Queries>(type: K): Promise<Queries[K]>;
export function api<K extends keyof Actions>(type: K, input: Actions[K][0]): Promise<Actions[K][1]>;
export async function api(type: string, input?: object): Promise<unknown> {
  const response = await invoke<{ success: boolean; data: unknown; error: { code: string; message: string } | null }>('nexus', {
    request: { type, ...input },
  });
  if (!response.success) throw new Error(response.error?.message ?? '操作失败');
  return response.data;
}

export const percent = (value: number | null | undefined) => value == null ? 'N/A' : `${value.toFixed(1)}%`;
export const unit = (value: number | null | undefined, suffix: string) => value == null ? 'N/A' : `${value} ${suffix}`;
export const rate = (value: number | null | undefined) => value == null ? 'N/A' : `${bytes(value)}/s`;
export const bytes = (value: number | null | undefined) => {
  if (value == null) return 'N/A';
  if (value < 1024) return `${value} B`;
  const unit = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** unit).toFixed(unit === 1 ? 0 : 1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
};
export const stamp = (value: number) => new Date(value).toLocaleString('zh-CN', {hour12: false});
export const fileStamp = (value: number) => stamp(value / 10_000 - 11_644_473_600_000);
export const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const matches = (query: string, ...fields: (string | number | null | undefined)[]) =>
  fields.some(field => String(field ?? '').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
