# Phụ lục: inventory sinh tự động

- Baseline snapshot: `b8525312b2a2dc836698c86f0604c0c34c80ad29`
- Sinh bởi `docs/coworker-bundle/tools/gen_inventory.py` (AST, stdlib). Không sửa tay.
- Chỉ liệt kê class và hàm công khai ở cấp module (không lồng); không có thân hàm.

## A. Module, class, hàm công khai

| File | Số dòng | Class | Hàm công khai |
|---|---|---|---|
| `coworker/__init__.py` | 26 | — | hook_factories, register_commands |
| `coworker/advisor/__init__.py` | 1 | — | — |
| `coworker/advisor/checkpoint.py` | 59 | Checkpoint | parse_checkpoint, hits |
| `coworker/advisor/consult.py` | 496 | ConsultResult, ActiveConsult | active_consult, breaker_open_seconds, record_breaker, claim_scope, release_scope, claims_in_flight, scope_in_flight, reset_breaker, serialize_transcript, current_run, is_thin_context, build_consult_prompt, run_consult |
| `coworker/advisor/evidence.py` | 579 | EvidenceReport | tool_call_paths, params_paths, written_paths, recent_checks, failing_checks, git_summary, git_toplevel, build_manifest, staged_candidate, head_compatible, manifest_paths, uncovered, verified_after_last_change, read_requested_files, pending_proposals_section, collect_evidence_report_sync, collect_evidence_sync, collect_evidence_report, collect_evidence, matches_any |
| `coworker/advisor/ledger.py` | 318 | — | parse_ledger, explicit_verdict, parse_closures, item_id, merge, unmet_done, open_count, shape, has_content, render |
| `coworker/advisor/policy.py` | 673 | RunScan, NudgeDecision, Admission, EffectivePolicy, ReviewResult | is_work_tool, scan_run, is_successful_consult, consults_in_run, run_anchor_id, allowed_turn_consults, effective_consults_in_run, commit_gate_pending, admit, scope_digest, goal_identity, open_goal_steps, final_context, final_digest, final_context_text, goal_fingerprint, scan_before_current_consult, consult_after_last_write, resolve_policy, review_config_error, is_irreversible_call, evaluate_review, classify_action, done_gate_applies, decide_review_nudge, decide_discussion_gate, review_nudge_text, done_gate_text |
| `coworker/advisor/state.py` | 567 | ReviewManifest, Review, Gate, UserApproval, AdvisorEffective | cap_reached, effective, mode_of, reasoning_effort_override, set_reasoning_effort, distill_preset_override, set_preset, review_epoch, apply_switch, set_mode, current_mode, gate_pending, set_gate_pending, pending_gate, review_of, record_review, set_user_approval, consume_user_approval, clear_gate, scope_concluded, record_scope, count_use, reset_uses, get_turn_baseline, mark_early_refusal, mark_user_request, clear_user_request, user_requested, record_consult, record_exchange, history, record_review_nudge, manifest_hinted, record_manifest_hint, review_nudge, last_consult, add_stuck_id, stuck_ids, ledger, apply_ledger, close_open_items, clear_ledger, count_work_step, checkpoint_fired, mark_checkpoint_fired, add_result_note, result_notes |
| `coworker/advisor/stuck.py` | 83 | StuckTracker | failure_signature |
| `coworker/advisor/tool.py` | 513 | AdvisorTool | project_root_for |
| `coworker/agents/__init__.py` | 5 | — | — |
| `coworker/agents/contract.py` | 88 | — | contract_example, strip_trailing_contract, parse_guest_contract, contract_repair_message |
| `coworker/agents/home.py` | 120 | — | agent_home_path, list_agent_skills, scaffold_agent_home, init_agent |
| `coworker/agents/notes_tool.py` | 156 | AgentNotesTool | — |
| `coworker/agents/prompt.py` | 95 | — | resolve_home, legacy_prompt, inherited_skills_summary, build_system_prompt |
| `coworker/agents/runtime.py` | 277 | GuestResult, GuestHook, AgentRuntime | to_guest_result |
| `coworker/agents/thread.py` | 133 | AgentThreadStore | agent_threads_dir, clear_room_threads |
| `coworker/agents/toolset.py` | 167 | — | mcp_server_from_allow_pattern, pattern_to_glob, matches_tool_name, matches_any, apply_policy, build_tools, subagent_tool_context |
| `coworker/browser/__init__.py` | 1 | — | — |
| `coworker/browser/daemon.py` | 265 | — | default_log_path, daemon_status, start_daemon, ensure_daemon, auto_start_hook, stop_daemon |
| `coworker/browser/journal.py` | 77 | OpenSession, BrowserJournal | — |
| `coworker/browser/location.py` | 83 | — | locate_bsk, extension_dir, load_extension_hint, browser_status |
| `coworker/browser/policy.py` | 55 | PolicyError | host_of, is_denied, check_url, mode_for |
| `coworker/browser/registry.py` | 271 | OwnedSession, BrowserSessionRegistry | ended_reason, is_session_ended |
| `coworker/browser/runner.py` | 166 | BskError, BskRunner | bsk_env |
| `coworker/browser/tools.py` | 339 | _BrowserTool, BrowserSessionTool, BrowserPageTool, BrowserInspectTool, BrowserInteractTool | bsk_program, registry_for |
| `coworker/coding/__init__.py` | 1 | — | — |
| `coworker/coding/backends/__init__.py` | 31 | — | — |
| `coworker/coding/backends/base.py` | 180 | BackendStats, BackendResult, BackendEventProgress, BackendEventTool, BackendEventText, BackendEventDone, BackendEventError, BackendCapabilities, BackendRun, CodingBackend | sandbox_policy_for, backend_for |
| `coworker/coding/backends/jsonl.py` | 208 | StderrRingBuffer | parse_jsonl_line, iter_jsonl_stream, drain_stderr_to_buffer, spawn_process_group, terminate_process_group |
| `coworker/coding/backends/pi.py` | 480 | PiRun, PiBackend | parse_pi_stats |
| `coworker/coding/brief.py` | 41 | — | render_rules, render_brief, render_acceptance_failure_prompt |
| `coworker/coding/commands.py` | 345 | — | cmd_code |
| `coworker/coding/contract.py` | 124 | CodingContract | — |
| `coworker/coding/direct.py` | 266 | FileInfo, Manifest, Changes, RestoreResult | scan, take_snapshot, load_manifest, diff_manifest, text_diff, restore |
| `coworker/coding/doctor.py` | 147 | DoctorCheck | run_doctor, render_doctor_report |
| `coworker/coding/guard.py` | 247 | _Spec, WriteReport, WriteWatch | blocked_reason, watch_specs |
| `coworker/coding/init_repo.py` | 322 | InitError, InitPlan | plan_init, run_init, format_plan |
| `coworker/coding/orchestrator.py` | 927 | CodingOrchestrator | format_delivery_message, format_plan_message |
| `coworker/coding/pi/__init__.py` | 21 | — | — |
| `coworker/coding/pi/client.py` | 486 | EventSubscription, PiClient | — |
| `coworker/coding/pi/entries.py` | 54 | — | extract_report, count_blocks, extract_gate |
| `coworker/coding/pi/protocol.py` | 193 | Command, Response, Event, RawEvent, AgentStartEvent, AgentEndEvent, AgentSettledEvent, TurnStartEvent, TurnEndEvent, MessageStartEvent, MessageUpdateEvent, MessageEndEvent, ToolExecutionStartEvent, ToolExecutionUpdateEvent, ToolExecutionEndEvent, ExtensionUiRequestEvent | parse_rpc_event |
| `coworker/coding/pi/questions.py` | 157 | PendingQuestion, QuestionRouter | register_router, get_router, unregister_router |
| `coworker/coding/pi/transport.py` | 128 | JsonlChannel | — |
| `coworker/coding/pi/version.py` | 52 | — | resolve_pi_binary, get_pi_version, check_pi_version_async, check_pi_version |
| `coworker/coding/project.py` | 245 | ProjectError, DirectConfirmationError, ProjectTarget | path_key, direct_allowed, grant_direct, revoke_direct, set_pending_direct, set_init_preview, init_preview, clear_init_preview, pending_direct, clear_pending_direct, session_project_path, resolve_project |
| `coworker/coding/resume.py` | 29 | — | notify_interrupted_tasks |
| `coworker/coding/review.py` | 187 | — | render_reviewer_prompt, run_review |
| `coworker/coding/runner.py` | 347 | CodingRunner | — |
| `coworker/coding/runtime.py` | 122 | BackendStats, SessionSpec, ModelSpec, RunOutcome, CodingRuntime | parse_pi_stats |
| `coworker/coding/sandbox.py` | 504 | SandboxUnavailableError, SandboxPolicy, GitLayout, WslInfo | check_available, git_layout, git_binds, scratch_dir, wrap_argv, wsl_info, wsl_paths, seatbelt_profile |
| `coworker/coding/session_tasks.py` | 97 | CodingTaskMutationError | mutate_coding_task |
| `coworker/coding/tasks.py` | 208 | CodingTask, TaskRegistry | generate_task_id, shared_registry, reset_shared_registries |
| `coworker/coding/tools.py` | 454 | CodingAgentTool | — |
| `coworker/coding/workspace.py` | 309 | WorkspaceError, ProjectKind, WorkspaceManager | inspect_project |
| `coworker/commands.py` | 534 | — | cmd_advisor, cmd_room, cmd_workflow, cmd_ctx, cmd_agent, register |
| `coworker/config.py` | 415 | ExecutorProfile, AdvisorConfig, NamePolicy, SkillPolicy, RoomAgentConfig, RoomConfig, TrimConfig, KeepaliveConfig, ContextPruningSchema, ContextConfig, WorkflowConfig, PiPhaseConfig, PiPhases, PiBackendConfig, RepoConfig, CodingAgentConfig, StagingConfig, ImageReviewConfig, BrowserConfig, CoworkerConfig | coworker_config_path, load_coworker_config, invalidate_coworker_config_cache, set_coworker_config_override, config_generation |
| `coworker/context/__init__.py` | 1 | — | — |
| `coworker/context/cache_policy.py` | 89 | CacheTtlPolicy | provider_family, supports_ttl1h, resolve |
| `coworker/context/keepalive.py` | 452 | _Capture | evaluate, mark_in_flight, mark_real_turn, capture, ensure_runner, status_for, status, cancel_all |
| `coworker/context/keepalive_state.py` | 110 | KeepWarmSetting | clamp_window, effective, apply |
| `coworker/context/metrics.py` | 121 | CallSample, _Totals | record, snapshot, reset |
| `coworker/context/optimizer.py` | 546 | SessionCacheState, OptimizePolicy, ContextLatch | fingerprint, structural_hash, soft_hash, resolve_latched, state_for, touch, reset_states, reset, cache_ttl_seconds, classify_junk, rewrite_message, optimize_payload, describe, project_savings |
| `coworker/context/pruning.py` | 237 | SoftTrimSettings, HardClearSettings, ContextPruningConfig | estimate_message_chars, estimate_context_chars, find_assistant_cutoff_index, find_first_user_index, prune_context_messages |
| `coworker/context/tools.py` | 89 | MarkContextWastedTool | wasted_ids |
| `coworker/directives.py` | 433 | — | advisor_commitments, agent_capability_highlights, room_owner, room_guest, room_member, coding_mention_note, advisor_mention_note, persona_section, persona_direct |
| `coworker/hook.py` | 1573 | CoworkerHook | create_coworker_hook |
| `coworker/image/__init__.py` | 1 | — | — |
| `coworker/image/annotations.py` | 195 | AnnotationError, Edit, Annotations | parse_annotations, parse_report, describe |
| `coworker/image/raster.py` | 111 | RasterError | region_mask, composite, draw_text |
| `coworker/image/saving.py` | 85 | SaveError | family_stem, save_to_workspace |
| `coworker/image/tools.py` | 366 | _ImageTool, ImageAnnotationsReadTool, ImageEditTool, ImageCompositeTool, RenderTextTool, ImageVersionSaveTool | — |
| `coworker/image/versions.py` | 172 | VersionError, ImageVersion | version_root, source_key, save_version, resolve_version, version_meta, list_versions, purge_session, purge_stale |
| `coworker/metrics_store/__init__.py` | 301 | — | empty_metrics_payload, metrics_store_path, get_metrics_store, record_turn, record_ping, record_coding_run, record_tool_result, record_advisor_consult, tool_summary, advisor_summary, coding_runs_payload, metrics_payload |
| `coworker/metrics_store/error_kind.py` | 76 | — | classify_tool_error, split_result_chars |
| `coworker/metrics_store/models.py` | 94 | MetricRow, CodingRunRow, ToolResultRow, AdvisorConsultRow | — |
| `coworker/metrics_store/store.py` | 734 | CoworkerMetricsStore | — |
| `coworker/obscura/__init__.py` | 1 | — | — |
| `coworker/obscura/cdp.py` | 287 | CdpError, BrowserHandle, _EventBuffers, CdpConnection | new_session_token |
| `coworker/obscura/config.py` | 47 | ObscuraConfig | — |
| `coworker/obscura/daemon.py` | 330 | ObscuraError, ObscuraDaemon | log_path, state_path, resolve_binary, shutdown_all_daemons |
| `coworker/obscura/extract.py` | 61 | — | truncate, store_screenshot, artifact_view, decode_png_base64 |
| `coworker/obscura/js.py` | 328 | — | resolve_selector, click_js, fill_js, type_js, press_js, select_js, scroll_js, wait_for_js, has_text_js |
| `coworker/obscura/policy.py` | 75 | PolicyError | host_of, is_private_ip_literal, is_denied, check_url, mode_for |
| `coworker/obscura/registry.py` | 186 | RegistryError, ObscuraSession, SessionRegistry | registry_for_loop, idle_reaper_loop |
| `coworker/obscura/status.py` | 130 | — | binary_status, daemon_status, test_connection |
| `coworker/obscura/tools.py` | 413 | _ObscuraTool, ObscuraSessionTool, ObscuraPageTool, ObscuraReadTool, ObscuraActTool | — |
| `coworker/persona.py` | 90 | — | get_persona_id, resolve_persona, set_persona_id |
| `coworker/room/__init__.py` | 1 | — | — |
| `coworker/room/queue_store.py` | 106 | RoomQueueStore | delegation_to_dict, delegation_from_dict |
| `coworker/room/scheduler.py` | 878 | RoomActor, Delegation, ActiveGuest, GuestOutcome, _Room, RoomSnapshot | room_snapshot, is_armed, set_armed, mention_ids, mentioned_agents, known_delegate_targets, record_delegation, pending_delegations, reset_chain_budget, maybe_start_room_run, clear_room, resume_room, notify_interrupted_rooms, reset_rooms |
| `coworker/room/store.py` | 162 | RoomEntry, RoomStateStore, RoomTranscript | room_id_for, rooms_dir |
| `coworker/room/tools.py` | 266 | _RoomTool, AgentsListTool, RoomDelegateTool, RoomStateTool | room_armed_for |
| `coworker/runtime.py` | 281 | CoworkerServices | bind_services, services, set_services, remember_live_messages, forget_live_messages, live_messages, remember_live_session, forget_live_session, live_session, mark_turn_running, mark_turn_finished, turn_running_since, reset_running_turns, session_state, get_session, runtime_for_preset, turn_kind, is_automated_turn, inject_turn, post_to_chat, spawn_background |
| `coworker/session_api.py` | 202 | SessionApiError | apply_advisor, apply_keepalive, apply_context, apply_persona, apply_coding |
| `coworker/settings_api.py` | 589 | CoworkerSettingsError | detect_backend, detect_backends, check_repo, coworker_settings_payload, coworker_metrics_payload, coworker_phase_models_payload, update_coworker_settings |
| `coworker/staged/__init__.py` | 0 | — | — |
| `coworker/staged/guard.py` | 45 | — | blocked_paths, block_message |
| `coworker/staged/snapshots.py` | 170 | — | capture, baseline, list_changed, keep, discard |
| `coworker/staged/store.py` | 217 | ProposalError | propose, list_pending, resolve |
| `coworker/staged/tools.py` | 84 | FileWriteStagedTool | — |
| `coworker/status.py` | 420 | — | coworker_session_status |
| `coworker/tools_base.py` | 43 | CoworkerTool | — |
| `coworker/transcript.py` | 87 | — | as_dict, as_list, content_text, message_text, tool_calls, tool_call_name, tool_call_arguments, is_auto_turn, is_genuine_user, user_turn_starts, elide |
| `coworker/websession/__init__.py` | 1 | — | — |
| `coworker/websession/client.py` | 1035 | BskWebSessionClient | journal_dir, build_websession_client, require_browser_config, registry_for, pacing_for |
| `coworker/websession/gemini_dom.py` | 306 | GeminiWebMode | normalize_model_id, resolve_gemini_web_mode, current_matches_mode, match_mode_option |
| `coworker/websession/image_client.py` | 769 | DrawnImage, _DownloadFile, BskWebSessionImageClient | default_downloads_dir, delete_downloaded_copy, draw_budget, build_websession_image_client, shared_websession_image_client |
| `coworker/websession/image_dom.py` | 220 | — | — |
| `coworker/websession/pacing.py` | 367 | PacingPolicy, PacerUsage, PacerSlot, UsageLedger, SessionPacer | — |
| `coworker/workflows/__init__.py` | 1 | — | — |
| `coworker/workflows/compiler.py` | 497 | WorkflowCompilationError | compile_workflow, register_compiled_app |
| `coworker/workflows/distill.py` | 914 | Phase, DistillSource, DistillResult | load_distill_source, normalize_workflow_slug, segment, distill, resolve_distill_preset, serialize_session_evidence, distill_sessions |
| `coworker/workflows/drive.py` | 418 | Injection | binding, start, status, cancel, resume, extract_last_json, example_from_schema, step_prompt, on_turn_end |
| `coworker/workflows/engine.py` | 380 | WorkflowEngineError, StepState, RunState | make_emitter, join_blockers, abort_run, activate, reeval_joins, maybe_finish, complete_step, check_graph_pin, start_run, next_focus_step |
| `coworker/workflows/format.py` | 342 | Edge, Step, Workflow, Validation | parse_frontmatter, parse_wikilink, parse_next_section, parse_output_schema, load_step, load_workflow, can_reach, graph_fingerprint, validate_workflow, validate_against_schema |
| `coworker/workflows/listeners.py` | 38 | — | subscribe, publish |
| `coworker/workflows/registry.py` | 166 | WorkflowListing, RunStore | workflows_root, builtin_skills_root, builtin_workflows_root, resolve_ref, list_workflows, new_run_id |
| `coworker/workflows/tools.py` | 188 | WorkflowRunTool, WorkflowDistillTool | — |
| `llm_proxy/__init__.py` | 25 | — | — |
| `llm_proxy/budget.py` | 112 | BudgetTracker | get_period_key |
| `llm_proxy/context.py` | 287 | _Capture | conversation_id, session_key_for, resolve_context_optimize, resolve_cache_retention, capture_keepalive, status, reset |
| `llm_proxy/engine.py` | 152 | BudgetExceededError | run_completion |
| `llm_proxy/http_util.py` | 57 | — | as_dict, as_list, error_json, sse_response, sse_data, sse_event |
| `llm_proxy/keys.py` | 138 | — | hash_secret, generate_secret, prefix_hint, find_key, validate_secret, key_allows_model, key_allows_provider, new_key, regenerate, public_key, list_public |
| `llm_proxy/models.py` | 108 | — | authenticated_catalog, visible_models, openai_model_list, anthropic_model_list |
| `llm_proxy/router.py` | 152 | RouterResolution | resolve_target |
| `llm_proxy/runtime.py` | 61 | LlmProxyStartOptions, LlmProxyRuntime | llm_proxy_runtime_paths |
| `llm_proxy/server.py` | 213 | _AuthThrottle, LLMProxyServer | — |
| `llm_proxy/surfaces/anthropic.py` | 358 | — | handle_anthropic_messages |
| `llm_proxy/surfaces/openai_chat.py` | 207 | — | handle_openai_chat |
| `llm_proxy/usage.py` | 106 | — | record, aggregate |
| `providers/anthropic_oauth.py` | 978 | AnthropicOAuthError, AnthropicOAuthReauthRequiredError, AnthropicToken, _CallbackResult, AnthropicOAuthLoginFlow, ProactiveRefresher | generate_pkce, token_is_fresh, is_permanent_grant_failure, next_backoff_ms, next_refresh_delay_ms, get_anthropic_oauth_storage_path, load_anthropic_token, write_anthropic_token, logout_anthropic_oauth, get_anthropic_oauth_login_status, add_anthropic_oauth_status_listener, record_rotated_access_token, resolve_rotated_authorization, exchange_code_for_tokens, refresh_anthropic_token, get_anthropic_oauth_token, start_anthropic_oauth_login, login_anthropic_oauth, start_proactive_refresher, get_anthropic_oauth_model_catalog, invalidate_anthropic_oauth_model_catalog |
| `providers/patcher/__init__.py` | 118 | — | — |
| `providers/patcher/proxy.py` | 1269 | AnthropicPatcherProxy | collect_error_codes, describe_rate_limit, append_error_hint, describe_upstream_error, is_retryable_connect_error, transform_system_blocks, transform_tools, curtail_tools, curtail_tool_choice, transform_request, build_upstream_headers, reverse_sse_event, reverse_full_response, strip_deferred_tool_search_shape, get_patcher_proxy, start_anthropic_patcher_proxy, stop_anthropic_patcher_proxy |
| `providers/patcher/rules.py` | 1064 | PatcherRule, PatcherConfig | render_template, mcp_name_allowed, tool_name_allowed, allowlist_tool_name_rules, is_mcp_tool_name, sanitize_mcp_server_name, to_cc_mcp_tool_name, from_cc_mcp_tool_name, build_mcp_wire_maps, effective_tool_name_rules, compare_versions, resolve_claude_code_version, apply_rules, rules_by_category, response_text_rules, response_tool_input_rules, build_tool_name_maps, builtin_rules, parse_rules, default_config, merge_rules, merge_config |
| `providers/patcher/sse.py` | 168 | SseReframer | create_anthropic_sse_reframer |

## B. Tên tool (hằng `*_TOOL`)

| Tên tool gửi cho LLM | Hằng | File |
|---|---|---|
| `advisor` | `ADVISOR_TOOL` | `coworker/advisor/tool.py` |
| `browser_session` | `SESSION_TOOL` | `coworker/browser/tools.py` |
| `browser_page` | `PAGE_TOOL` | `coworker/browser/tools.py` |
| `browser_inspect` | `INSPECT_TOOL` | `coworker/browser/tools.py` |
| `browser_interact` | `INTERACT_TOOL` | `coworker/browser/tools.py` |
| `coding_agent` | `CODING_TOOL` | `coworker/coding/tools.py` |
| `mark_context_wasted` | `WASTED_TOOL` | `coworker/context/tools.py` |
| `image_annotations_read` | `IMAGE_READ_TOOL` | `coworker/image/tools.py` |
| `image_edit` | `IMAGE_EDIT_TOOL` | `coworker/image/tools.py` |
| `image_composite` | `IMAGE_COMPOSITE_TOOL` | `coworker/image/tools.py` |
| `render_text` | `IMAGE_TEXT_TOOL` | `coworker/image/tools.py` |
| `image_version_save` | `IMAGE_VERSION_TOOL` | `coworker/image/tools.py` |
| `obscura_session` | `SESSION_TOOL` | `coworker/obscura/tools.py` |
| `obscura_page` | `PAGE_TOOL` | `coworker/obscura/tools.py` |
| `obscura_read` | `READ_TOOL` | `coworker/obscura/tools.py` |
| `obscura_act` | `ACT_TOOL` | `coworker/obscura/tools.py` |
| `file_write_staged` | `STAGED_TOOL` | `coworker/staged/tools.py` |
