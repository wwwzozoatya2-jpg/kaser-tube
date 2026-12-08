use serde_json::{json, Value};

const API: &str = "https://www.googleapis.com/youtube/v3";

/// One call to the YouTube Data API v3. The API key comes from the app's settings on the device.
async fn get(path: &str, params: &[(&str, String)], key: &str) -> Result<Value, String> {
    if key.trim().is_empty() {
        return Err("no_key".to_string());
    }
    let mut query: Vec<(&str, String)> = params.to_vec();
    query.push(("key", key.trim().to_string()));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(format!("{}/{}", API, path))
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![trending, search, video])
        .run(tauri::generate_context!())
        .expect("error while running Kaser Tube");
}
