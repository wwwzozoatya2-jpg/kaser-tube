use serde_json::{json, Value};

const API: &str = "https://www.googleapis.com/youtube/v3";

/// Read-only proxy for the YouTube Data API. The API key lives in the Worker, so the app ships
/// without one and nobody has to paste anything on the phone. Only used when the hidden manual
/// key is empty.
const PROXY: &str = "https://kaser-tube-api.www-zozoatya.workers.dev";

/// One read call to the YouTube Data API v3. Goes through the proxy by default; if the owner typed
/// a key into the hidden fallback field, it goes straight to Google with that key instead.
async fn get(path: &str, params: &[(&str, String)], key: &str) -> Result<Value, String> {
    let typed = key.trim();
    let mut query: Vec<(&str, String)> = params.to_vec();
    if !typed.is_empty() {
        query.push(("key", typed.to_string()));
    }
    let base = if typed.is_empty() { PROXY } else { API };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(format!("{}/{}", base, path))
        .query(&query)
        .send()
        .await
        .map_err(|e| format!("network: {}", e))?;
    let status = response.status();
    let body: Value = response.json().await.map_err(|e| format!("bad reply: {}", e))?;
    if !status.is_success() {
        let message = body["error"]["message"].as_str().unwrap_or("request failed");
        let reason = body["error"]["errors"][0]["reason"].as_str().unwrap_or("");
        return Err(format!("{} {} {}", status.as_u16(), message, reason).trim().to_string());
    }
    Ok(body)
}

/// A video as the app shows it, from a videos.list item.
fn item_of(v: &Value) -> Value {
    let id = match v["id"].as_str() {
        Some(s) => s.to_string(),
        None => v["id"]["videoId"].as_str().unwrap_or("").to_string(),
    };
    let sn = &v["snippet"];
    let thumbs = &sn["thumbnails"];
    let thumb = thumbs["medium"]["url"]
        .as_str()
        .or_else(|| thumbs["high"]["url"].as_str())
        .or_else(|| thumbs["default"]["url"].as_str())
        .unwrap_or("");
    json!({
        "id": id,
        "title": sn["title"],
        "channel": sn["channelTitle"],
        "channelId": sn["channelId"],
        "thumb": thumb,
        "published": sn["publishedAt"],
        "duration": v["contentDetails"]["duration"],
        "views": v["statistics"]["viewCount"],
        "likes": v["statistics"]["likeCount"],
        "description": sn["description"]
    })
}

fn items_of(list: &Value) -> Vec<Value> {
    match list["items"].as_array() {
        Some(a) => a.iter().map(item_of).collect(),
        None => Vec::new(),
    }
}

#[tauri::command]
async fn trending(key: String, region: String) -> Result<Value, String> {
    let list = get(
        "videos",
        &[
            ("part", "snippet,contentDetails,statistics".to_string()),
            ("chart", "mostPopular".to_string()),
            ("regionCode", region),
            ("maxResults", "25".to_string()),
        ],
        &key,
    )
    .await?;
    Ok(json!({ "items": items_of(&list), "next": list["nextPageToken"] }))
}

#[tauri::command]
async fn search(key: String, query: String, page: Option<String>) -> Result<Value, String> {
    let mut params: Vec<(&str, String)> = vec![
        ("part", "snippet".to_string()),
        ("type", "video".to_string()),
        ("maxResults", "20".to_string()),
        ("q", query),
    ];
    if let Some(token) = page {
        if !token.is_empty() {
            params.push(("pageToken", token));
        }
    }
    let found = get("search", &params, &key).await?;
    let ids: Vec<String> = match found["items"].as_array() {
        Some(a) => a
            .iter()
            .filter_map(|i| i["id"]["videoId"].as_str().map(|s| s.to_string()))
            .collect(),
        None => Vec::new(),
    };
    let items: Vec<Value> = if ids.is_empty() {
        Vec::new()
    } else {
        let details = get(
            "videos",
            &[
                ("part", "snippet,contentDetails,statistics".to_string()),
                ("id", ids.join(",")),
            ],
            &key,
        )
        .await?;
        items_of(&details)
    };
    Ok(json!({ "items": items, "next": found["nextPageToken"] }))
}

#[tauri::command]
async fn video(key: String, id: String) -> Result<Value, String> {
    let details = get(
        "videos",
        &[
            ("part", "snippet,contentDetails,statistics".to_string()),
            ("id", id),
        ],
        &key,
    )
    .await?;
    let items = items_of(&details);
    Ok(items.into_iter().next().unwrap_or(Value::Null))
}

/// Percent-encode a query value without pulling in a crate.
fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// The newest uploads of a channel. Its uploads playlist is the channel id with UC -> UU, so this
/// is one playlistItems.list plus one videos.list: a couple of quota units, not a 100-unit search.
#[tauri::command]
async fn channel_uploads(key: String, channel_id: String) -> Result<Value, String> {
    let id = channel_id.trim();
    if !id.starts_with("UC") || id.len() < 5 {
        return Err("bad_channel".to_string());
    }
    let uploads = format!("UU{}", &id[2..]);
    let list = get(
        "playlistItems",
        &[
            ("part", "contentDetails".to_string()),
            ("playlistId", uploads),
            ("maxResults", "50".to_string()),
        ],
        &key,
    )
    .await?;
    let ids: Vec<String> = match list["items"].as_array() {
        Some(a) => a
            .iter()
            .filter_map(|i| i["contentDetails"]["videoId"].as_str().map(|s| s.to_string()))
            .collect(),
        None => Vec::new(),
    };
    if ids.is_empty() {
        return Ok(json!({ "items": [] }));
    }
    let details = get(
        "videos",
        &[
            ("part", "snippet,contentDetails,statistics".to_string()),
            ("id", ids.join(",")),
        ],
        &key,
    )
    .await?;
    Ok(json!({ "items": items_of(&details) }))
}

/// Top-level comments for a video: one quota unit. Uploaders can switch comments off, and Google
/// answers that with a 403 and the reason commentsDisabled, so it comes back as an empty list with
/// a flag instead of an error the app would show as a failure.
#[tauri::command]
async fn comments(key: String, video_id: String) -> Result<Value, String> {
    let list = match get(
        "commentThreads",
        &[
            ("part", "snippet".to_string()),
            ("videoId", video_id),
            ("maxResults", "20".to_string()),
            ("order", "relevance".to_string()),
            ("textFormat", "plainText".to_string()),
        ],
        &key,
    )
    .await
    {
        Ok(v) => v,
        Err(e) if e.contains("commentsDisabled") => {
            return Ok(json!({ "items": [], "disabled": true }))
        }
        Err(e) => return Err(e),
    };
    let mut out: Vec<Value> = Vec::new();
    if let Some(rows) = list["items"].as_array() {
        for row in rows {
            let c = &row["snippet"]["topLevelComment"]["snippet"];
            let text = c["textDisplay"].as_str().unwrap_or("");
            if text.is_empty() {
                continue;
            }
            out.push(json!({
                "author": c["authorDisplayName"].as_str().unwrap_or(""),
                "text": text,
                "likes": c["likeCount"].as_i64().unwrap_or(0),
                "published": c["publishedAt"].as_str().unwrap_or(""),
                "replies": row["snippet"]["totalReplyCount"].as_i64().unwrap_or(0)
            }));
        }
    }
    Ok(json!({ "items": out, "disabled": false }))
}

/// Channel names, handles, avatars and subscriber counts for a batch of ids. One quota unit for
/// up to fifty channels, which is what makes the "@handle  175K" line under a card possible.
#[tauri::command]
async fn channel_info(key: String, ids: String) -> Result<Value, String> {
    let list = get(
        "channels",
        &[
            ("part", "snippet,statistics".to_string()),
            ("id", ids),
        ],
        &key,
    )
    .await?;
    let mut out: Vec<Value> = Vec::new();
    if let Some(rows) = list["items"].as_array() {
        for c in rows {
            let sn = &c["snippet"];
            let th = &sn["thumbnails"];
            let avatar = th["medium"]["url"]
                .as_str()
                .or_else(|| th["default"]["url"].as_str())
                .unwrap_or("");
            out.push(json!({
                "id": c["id"],
                "title": sn["title"],
                "handle": sn["customUrl"].as_str().unwrap_or(""),
                "avatar": avatar,
                "subs": c["statistics"]["subscriberCount"].as_str().unwrap_or(""),
                "videos": c["statistics"]["videoCount"].as_str().unwrap_or("")
            }));
        }
    }
    Ok(json!({ "items": out }))
}

/// The videos he liked, newest first. Authorized call, goes straight to Google with his token.
#[tauri::command]
async fn liked_videos(app: tauri::AppHandle, client_id: String) -> Result<Value, String> {
    let list = authed(
        &app,
        &client_id,
        "GET",
        "videos",
        &[
            ("part", "snippet,contentDetails,statistics".to_string()),
            ("myRating", "like".to_string()),
            ("maxResults", "30".to_string()),
        ],
        None,
    )
    .await?;
    Ok(json!({ "items": items_of(&list) }))
}

/// His own playlists.
#[tauri::command]
async fn playlists_list(app: tauri::AppHandle, client_id: String) -> Result<Value, String> {
    let list = authed(
        &app,
        &client_id,
        "GET",
        "playlists",
        &[
            ("part", "snippet,contentDetails".to_string()),
            ("mine", "true".to_string()),
            ("maxResults", "50".to_string()),
        ],
        None,
    )
    .await?;
    let mut out: Vec<Value> = Vec::new();
    if let Some(rows) = list["items"].as_array() {
        for p in rows {
            let th = &p["snippet"]["thumbnails"];
            let thumb = th["medium"]["url"]
                .as_str()
                .or_else(|| th["default"]["url"].as_str())
                .unwrap_or("");
            out.push(json!({
                "id": p["id"],
                "title": p["snippet"]["title"],
                "count": p["contentDetails"]["itemCount"],
                "thumb": thumb
            }));
        }
    }
    Ok(json!({ "items": out }))
}

/// The videos inside a playlist: one playlistItems call, then one videos call for the details.
#[tauri::command]
async fn playlist_items(key: String, playlist_id: String) -> Result<Value, String> {
    let list = get(
        "playlistItems",
        &[
            ("part", "contentDetails".to_string()),
            ("playlistId", playlist_id),
            ("maxResults", "50".to_string()),
        ],
        &key,
    )
    .await?;
    let ids: Vec<String> = match list["items"].as_array() {
        Some(a) => a
            .iter()
            .filter_map(|i| i["contentDetails"]["videoId"].as_str().map(|s| s.to_string()))
            .collect(),
        None => Vec::new(),
    };
    if ids.is_empty() {
        return Ok(json!({ "items": [] }));
    }
    let details = get(
        "videos",
        &[
            ("part", "snippet,contentDetails,statistics".to_string()),
            ("id", ids.join(",")),
        ],
        &key,
    )
    .await?;
    Ok(json!({ "items": items_of(&details) }))
}

/// Google's consent URL for the official sign-in, used once a client id exists. The client is an
/// Android OAuth client (package + SHA-1), so there is no secret and PKCE carries the proof.
#[tauri::command]
fn oauth_url(client_id: String, code_challenge: String, state: String) -> String {
    let scopes = "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl";
    format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&prompt=consent&access_type=offline",
        enc(client_id.trim()),
        enc(scopes),
        enc(&code_challenge),
        enc(&state)
    )
}

// ---- official sign-in (PKCE, public client, no secret) and account sync ----

use tauri::Manager;

const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Tokens {
    access: String,
    refresh: String,
    expires_at: i64,
    scope: String,
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn token_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("tokens.json"))
}

fn load_tokens(app: &tauri::AppHandle) -> Option<Tokens> {
    let path = token_path(app).ok()?;
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_tokens(app: &tauri::AppHandle, t: &Tokens) -> Result<(), String> {
    let path = token_path(app)?;
    let text = serde_json::to_string(t).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// The token endpoint takes a form body and answers with either tokens or an error object.
async fn token_post(form: &[(&str, String)]) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(TOKEN_URL)
        .form(form)
        .send()
        .await
        .map_err(|e| format!("network: {}", e))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("bad reply: {}", e))?;
    let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let message = body["error_description"]
            .as_str()
            .or_else(|| body["error"].as_str())
            .unwrap_or("sign in failed");
        return Err(format!("{} {}", status.as_u16(), message).trim().to_string());
    }
    Ok(body)
}

/// The access token, refreshed first when it is close to expiring.
async fn fresh_token(app: &tauri::AppHandle, client_id: &str) -> Result<String, String> {
    let mut t = load_tokens(app).ok_or_else(|| "not_signed_in".to_string())?;
    if !t.access.is_empty() && now_secs() < t.expires_at {
        return Ok(t.access);
    }
    if t.refresh.is_empty() {
        return Err("not_signed_in".to_string());
    }
    let body = token_post(&[
        ("client_id", client_id.trim().to_string()),
        ("refresh_token", t.refresh.clone()),
        ("grant_type", "refresh_token".to_string()),
    ])
    .await?;
    let access = body["access_token"].as_str().unwrap_or("").to_string();
    if access.is_empty() {
        return Err("not_signed_in".to_string());
    }
    t.access = access.clone();
    t.expires_at = now_secs() + body["expires_in"].as_i64().unwrap_or(3600) - 60;
    if let Some(s) = body["scope"].as_str() {
        t.scope = s.to_string();
    }
    save_tokens(app, &t)?;
    Ok(access)
}

/// One authorized call to the YouTube Data API. DELETE answers with an empty body, so the reply is
/// read as text first and only parsed when there is something to parse.
async fn authed(
    app: &tauri::AppHandle,
    client_id: &str,
    method: &str,
    path: &str,
    params: &[(&str, String)],
    body: Option<Value>,
) -> Result<Value, String> {
    let token = fresh_token(app, client_id).await?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("{}/{}", API, path);
    let mut request = if method == "POST" {
        client.post(&url)
    } else if method == "DELETE" {
        client.delete(&url)
    } else {
        client.get(&url)
    };
    request = request.bearer_auth(&token).query(params);
    if let Some(payload) = body {
        request = request.json(&payload);
    }
    let response = request.send().await.map_err(|e| format!("network: {}", e))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| format!("bad reply: {}", e))?;
    let out: Value = if text.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(&text).unwrap_or_else(|_| json!({}))
    };
    if !status.is_success() {
        let message = out["error"]["message"].as_str().unwrap_or("request failed");
        let reason = out["error"]["errors"][0]["reason"].as_str().unwrap_or("");
        return Err(format!("{} {} {}", status.as_u16(), message, reason).trim().to_string());
    }
    Ok(out)
}

/// Exchanges the one-time code for tokens. The redirect differs by client type, so it comes from
/// the app rather than being fixed here.
#[tauri::command]
async fn oauth_exchange(
    app: tauri::AppHandle,
    client_id: String,
    code: String,
    verifier: String,
    redirect_uri: String,
) -> Result<Value, String> {
    let body = token_post(&[
        ("client_id", client_id.trim().to_string()),
        ("code", code.trim().to_string()),
        ("code_verifier", verifier),
        ("grant_type", "authorization_code".to_string()),
        ("redirect_uri", redirect_uri),
    ])
    .await?;
    let access = body["access_token"].as_str().unwrap_or("").to_string();
    if access.is_empty() {
        return Err("no_token".to_string());
    }
    let t = Tokens {
        access,
        refresh: body["refresh_token"].as_str().unwrap_or("").to_string(),
        expires_at: now_secs() + body["expires_in"].as_i64().unwrap_or(3600) - 60,
        scope: body["scope"].as_str().unwrap_or("").to_string(),
    };
    save_tokens(&app, &t)?;
    Ok(json!({ "signed_in": true, "scope": t.scope }))
}

/// Stores an access token handed over by the native Google sign-in (no refresh token: the SDK
/// refreshes silently, so the app asks it again instead of keeping a long-lived secret).
#[tauri::command]
fn oauth_set_token(
    app: tauri::AppHandle,
    token: String,
    expires_in: Option<i64>,
) -> Result<Value, String> {
    let access = token.trim().to_string();
    if access.is_empty() {
        return Err("empty_token".to_string());
    }
    let t = Tokens {
        access,
        refresh: String::new(),
        expires_at: now_secs() + expires_in.unwrap_or(3300).clamp(60, 7200) - 60,
        scope: String::new(),
    };
    save_tokens(&app, &t)?;
    Ok(json!({ "signed_in": true, "expires_in": (t.expires_at - now_secs()).max(0) }))
}

/// Reports the account as signed in only while it can actually be used: a live access token, or a
/// refresh token that can mint one. A token file left over from an expired session is not signed in.
#[tauri::command]
fn oauth_status(app: tauri::AppHandle) -> Value {
    let now = now_secs();
    match load_tokens(&app) {
        Some(t) => {
            let live = !t.access.is_empty() && t.expires_at > now;
            let can_refresh = !t.refresh.is_empty();
            json!({
                "signed_in": live || can_refresh,
                "live": live,
                "has_refresh": can_refresh,
                "scope": t.scope,
                "expires_in": if live { (t.expires_at - now).max(0) } else { 0 }
            })
        }
        None => json!({ "signed_in": false, "live": false, "has_refresh": false, "scope": "", "expires_in": 0 }),
    }
}

#[tauri::command]
fn oauth_sign_out(app: tauri::AppHandle) -> Result<Value, String> {
    let path = token_path(&app)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(json!({ "signed_in": false }))
}

/// Finds the history playlist by name, or creates it as a private playlist. One list call plus at
/// most one insert, so this stays cheap even when it runs at startup.
#[tauri::command]
async fn history_playlist(
    app: tauri::AppHandle,
    client_id: String,
    title: String,
) -> Result<Value, String> {
    let wanted = title.trim().to_string();
    let mut page: Option<String> = None;
    for _ in 0..3 {
        let mut params = vec![
            ("part", "snippet".to_string()),
            ("mine", "true".to_string()),
            ("maxResults", "50".to_string()),
        ];
        if let Some(p) = &page {
            params.push(("pageToken", p.clone()));
        }
        let list = authed(&app, &client_id, "GET", "playlists", &params, None).await?;
        if let Some(rows) = list["items"].as_array() {
            for row in rows {
                let name = row["snippet"]["title"].as_str().unwrap_or("");
                if name.trim().eq_ignore_ascii_case(&wanted) {
                    return Ok(json!({ "playlistId": row["id"], "created": false }));
                }
            }
        }
        match list["nextPageToken"].as_str() {
            Some(p) => page = Some(p.to_string()),
            None => break,
        }
    }
    let payload = json!({
        "snippet": { "title": wanted },
        "status": { "privacyStatus": "private" }
    });
    let created = authed(
        &app,
        &client_id,
        "POST",
        "playlists",
        &[("part", "snippet,status".to_string())],
        Some(payload),
    )
    .await?;
    Ok(json!({ "playlistId": created["id"], "created": true }))
}

#[tauri::command]
async fn history_add(
    app: tauri::AppHandle,
    client_id: String,
    playlist_id: String,
    video_id: String,
) -> Result<Value, String> {
    let payload = json!({
        "snippet": {
            "playlistId": playlist_id,
            "resourceId": { "kind": "youtube#video", "videoId": video_id }
        }
    });
    let out = authed(
        &app,
        &client_id,
        "POST",
        "playlistItems",
        &[("part", "snippet".to_string())],
        Some(payload),
    )
    .await?;
    Ok(json!({ "id": out["id"] }))
}

/// Every video id already in the playlist, so the app never inserts the same video twice.
#[tauri::command]
async fn history_ids(
    app: tauri::AppHandle,
    client_id: String,
    playlist_id: String,
) -> Result<Value, String> {
    let mut ids: Vec<String> = Vec::new();
    let mut page: Option<String> = None;
    for _ in 0..10 {
        let mut params = vec![
            ("part", "contentDetails".to_string()),
            ("playlistId", playlist_id.clone()),
            ("maxResults", "50".to_string()),
        ];
        if let Some(p) = &page {
            params.push(("pageToken", p.clone()));
        }
        let list = authed(&app, &client_id, "GET", "playlistItems", &params, None).await?;
        if let Some(rows) = list["items"].as_array() {
            for row in rows {
                if let Some(v) = row["contentDetails"]["videoId"].as_str() {
                    ids.push(v.to_string());
                }
            }
        }
        match list["nextPageToken"].as_str() {
            Some(p) => page = Some(p.to_string()),
            None => break,
        }
    }
    Ok(json!({ "ids": ids }))
}

#[tauri::command]
async fn subs_list(app: tauri::AppHandle, client_id: String) -> Result<Value, String> {
    let mut out: Vec<Value> = Vec::new();
    let mut page: Option<String> = None;
    for _ in 0..10 {
        let mut params = vec![
            ("part", "snippet".to_string()),
            ("mine", "true".to_string()),
            ("maxResults", "50".to_string()),
        ];
        if let Some(p) = &page {
            params.push(("pageToken", p.clone()));
        }
        let list = authed(&app, &client_id, "GET", "subscriptions", &params, None).await?;
        if let Some(rows) = list["items"].as_array() {
            for row in rows {
                out.push(json!({
                    "subscriptionId": row["id"],
                    "channelId": row["snippet"]["resourceId"]["channelId"],
                    "title": row["snippet"]["title"]
                }));
            }
        }
        match list["nextPageToken"].as_str() {
            Some(p) => page = Some(p.to_string()),
            None => break,
        }
    }
    Ok(json!({ "items": out }))
}

#[tauri::command]
async fn subs_add(
    app: tauri::AppHandle,
    client_id: String,
    channel_id: String,
) -> Result<Value, String> {
    let payload = json!({
        "snippet": { "resourceId": { "kind": "youtube#channel", "channelId": channel_id } }
    });
    let out = authed(
        &app,
        &client_id,
        "POST",
        "subscriptions",
        &[("part", "snippet".to_string())],
        Some(payload),
    )
    .await?;
    Ok(json!({ "id": out["id"] }))
}

#[tauri::command]
async fn subs_remove(
    app: tauri::AppHandle,
    client_id: String,
    subscription_id: String,
) -> Result<Value, String> {
    authed(
        &app,
        &client_id,
        "DELETE",
        "subscriptions",
        &[("id", subscription_id)],
        None,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

/// rating: like, dislike or none.
#[tauri::command]
async fn rate_video(
    app: tauri::AppHandle,
    client_id: String,
    video_id: String,
    rating: String,
) -> Result<Value, String> {
    authed(
        &app,
        &client_id,
        "POST",
        "videos/rate",
        &[("id", video_id), ("rating", rating)],
        None,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

/// Google's own YouTube sign-in, opened in the app's WebView so the WebView ends up holding a real
/// youtube.com session and the embed stops asking for one. The app has a single WebView, so this
/// leaves the app page: a timer brings it back on its own, and the app reloads with the cookie jar
/// the sign-in just filled. Nothing here can leave the screen blank, because the timer always fires.
#[tauri::command]
async fn yt_signin(app: tauri::AppHandle, seconds: u64) -> Result<String, String> {
    let w = app
        .get_webview_window("main")
        .ok_or_else(|| "no main window".to_string())?;
    let home = w.url().map_err(|e| e.to_string())?;
    let target = tauri::Url::parse(
        "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fm.youtube.com%2F",
    )
    .map_err(|e| e.to_string())?;
    w.navigate(target).map_err(|e| e.to_string())?;
    let back = w.clone();
    let wait = seconds.clamp(30, 600);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(wait));
        let _ = back.navigate(home);
    });
    Ok(format!("away for {}s", wait))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_google_auth::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            trending,
            search,
            video,
            channel_uploads,
            comments,
            channel_info,
            liked_videos,
            playlists_list,
            playlist_items,
            oauth_url,
            oauth_exchange,
            oauth_set_token,
            oauth_status,
            oauth_sign_out,
            history_playlist,
            history_add,
            history_ids,
            subs_list,
            subs_add,
            subs_remove,
            rate_video,
            yt_signin
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kaser Tube");
}
