//! Browser adapters for QQ/Weixin command replies.
//!
//! The desktop app handles these requests through Tauri events and commands.
//! In headless/Web mode the same requests arrive over the paired WebSocket and
//! the browser answers them through these protected HTTP endpoints.

use fnagent_account::BotStatsAccount;
use serde::Deserialize;

use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StartRequestPayload {
    request_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StartResultPayload {
    request_id: String,
    status: String,
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StatsReplyPayload {
    request_id: String,
    plain: String,
    markdown: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StatsAccountPayload {
    selected_account_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StatsReadonlyPayload {
    account_key: String,
    bot_account: Option<BotStatsAccount>,
}

pub(super) async fn start_check(
    State(state): State<WebState>,
    Json(payload): Json<StartRequestPayload>,
) -> Json<bool> {
    Json(fnagent_app::bot::validate_start_request(&state.app_config, &payload.request_id).is_ok())
}

pub(super) async fn start_claim(
    State(state): State<WebState>,
    Json(payload): Json<StartRequestPayload>,
) -> Json<bool> {
    Json(fnagent_app::bot::claim_start_request(&state.app_config, &payload.request_id).is_ok())
}

pub(super) async fn start_result(
    State(state): State<WebState>,
    Json(payload): Json<StartResultPayload>,
) -> Result<StatusCode, (StatusCode, String)> {
    fnagent_app::bot::complete_start(
        &state.app_config,
        &payload.request_id,
        &payload.status,
        payload.reason.as_deref(),
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
    .map_err(|error| (StatusCode::BAD_REQUEST, error))
}

pub(super) async fn stats_reply(
    State(state): State<WebState>,
    Json(payload): Json<StatsReplyPayload>,
) -> Result<StatusCode, (StatusCode, String)> {
    fnagent_app::bot::complete_stats(
        &state.app_config,
        &payload.request_id,
        &payload.plain,
        payload.markdown.as_deref(),
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
    .map_err(|error| (StatusCode::BAD_REQUEST, error))
}

pub(super) async fn stats_account(
    Json(payload): Json<StatsAccountPayload>,
) -> Result<Json<BotStatsAccount>, (StatusCode, String)> {
    fnagent_account::resolve_bot_stats_account(payload.selected_account_key)
        .await
        .map(Json)
        .map_err(|error| (StatusCode::BAD_REQUEST, error))
}

pub(super) async fn stats_readonly(
    Json(payload): Json<StatsReadonlyPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let result = match payload.bot_account {
        Some(account) => {
            fnagent_account::get_bot_fishing_stats_readonly(payload.account_key, account).await
        }
        None => fnagent_account::get_fishing_stats_readonly(payload.account_key).await,
    };
    result
        .map(Json)
        .map_err(|error| (StatusCode::BAD_REQUEST, error))
}
