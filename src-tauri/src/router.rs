use crate::models::{ChatMessage, Message, ModelInfo, ProviderConfig};
use futures::Stream;
use serde_json::{json, Value};
use std::pin::Pin;

/// Get the list of available models across all configured providers
pub fn get_available_models() -> Vec<ModelInfo> {
    vec![
        // OpenAI
        ModelInfo {
            id: "gpt-4o".to_string(),
            name: "GPT-4o".to_string(),
            provider: "openai".to_string(),
            context_window: 128000,
            supports_streaming: true,
            supports_vision: true,
        },
        ModelInfo {
            id: "gpt-4o-mini".to_string(),
            name: "GPT-4o Mini".to_string(),
            provider: "openai".to_string(),
            context_window: 128000,
            supports_streaming: true,
            supports_vision: true,
        },
        // Anthropic
        ModelInfo {
            id: "claude-sonnet-4-20250514".to_string(),
            name: "Claude Sonnet 4".to_string(),
            provider: "anthropic".to_string(),
            context_window: 200000,
            supports_streaming: true,
            supports_vision: true,
        },
        ModelInfo {
            id: "claude-3-5-haiku-20241022".to_string(),
            name: "Claude 3.5 Haiku".to_string(),
            provider: "anthropic".to_string(),
            context_window: 200000,
            supports_streaming: true,
            supports_vision: true,
        },
        // DeepSeek
        ModelInfo {
            id: "deepseek-chat".to_string(),
            name: "DeepSeek V3".to_string(),
            provider: "deepseek".to_string(),
            context_window: 64000,
            supports_streaming: true,
            supports_vision: false,
        },
        ModelInfo {
            id: "deepseek-reasoner".to_string(),
            name: "DeepSeek R1".to_string(),
            provider: "deepseek".to_string(),
            context_window: 64000,
            supports_streaming: true,
            supports_vision: false,
        },
        // Local (LM Studio / llama.cpp / Ollama - OpenAI-compatible)
        ModelInfo {
            id: "local-model".to_string(),
            name: "Local model".to_string(),
            provider: "local".to_string(),
            context_window: 32768,
            supports_streaming: true,
            supports_vision: false,
        },
    ]
}

/// Map a model_id to its provider id, if known.
pub fn provider_for_model(model_id: &str) -> Option<&'static str> {
    match model_id {
        id if id.starts_with("gpt-") => Some("openai"),
        id if id.starts_with("claude-") => Some("anthropic"),
        id if id.starts_with("deepseek-") => Some("deepseek"),
        id if id.starts_with("local-") => Some("local"),
        _ => None,
    }
}

/// Resolve provider config from model_id.
/// `key_override` (e.g. loaded from the settings table) takes precedence over the
/// environment variable fallback.
fn resolve_provider(model_id: &str, key_override: Option<&str>) -> Option<ProviderConfig> {
    let provider_id = provider_for_model(model_id)?;

    // Prefer a caller-supplied key (settings table); otherwise fall back to env vars.
    let api_key = match key_override {
        Some(k) if !k.is_empty() => k.to_string(),
        _ => match provider_id {
            "openai" => std::env::var("OPENAI_API_KEY").unwrap_or_default(),
            "anthropic" => std::env::var("ANTHROPIC_API_KEY").unwrap_or_default(),
            "deepseek" => std::env::var("DEEPSEEK_API_KEY").unwrap_or_default(),
            "local" => std::env::var("LOCAL_LLM_API_KEY").unwrap_or_default(),
            _ => String::new(),
        },
    };

    let api_base = match provider_id {
        "openai" => "https://api.openai.com/v1",
        "anthropic" => "https://api.anthropic.com/v1",
        "deepseek" => "https://api.deepseek.com/v1",
        "local" => &std::env::var("LOCAL_LLM_BASE_URL").unwrap_or_else(|_| "http://127.0.0.1:1234/v1".to_string()),
        _ => "",
    };

    Some(ProviderConfig {
        id: provider_id.to_string(),
        name: provider_id.to_string(),
        api_base: api_base.to_string(),
        api_key,
        models: vec![model_id.to_string()],
    })
}

/// Send messages to the appropriate provider and return the response.
/// `client` is the shared reqwest Client from AppState (one connection pool,
/// with timeouts) — the old per-request `Client::new()` churned connections
/// and had no timeout (W2 audit).
pub async fn send_to_provider(
    client: &reqwest::Client,
    model_id: &str,
    history: &[Message],
    api_key_override: Option<String>,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let provider = resolve_provider(model_id, api_key_override.as_deref())
        .ok_or_else(|| format!("Unknown model: {}", model_id))?;

    if provider.api_key.is_empty() && provider.id != "local" {
        return Err(format!(
            "No API key configured for provider '{}'. Add one in Settings or set the {}_API_KEY environment variable.",
            provider.id,
            provider.id.to_uppercase()
        )
        .into());
    }

    // Convert history to chat messages
    let messages: Vec<ChatMessage> = history
        .iter()
        .map(|m| ChatMessage {
            role: m.role.clone(),
            content: m.content.clone(),
        })
        .collect();

    match provider.id.as_str() {
        "openai" | "deepseek" | "local" => {
            send_openai_compatible(client, &provider, model_id, &messages).await
        }
        "anthropic" => send_anthropic(&client, &provider, model_id, &messages).await,
        _ => Err(format!("Unsupported provider: {}", provider.id).into()),
    }
}

/// OpenAI-compatible API (works for OpenAI, DeepSeek, Groq, OpenRouter, etc.)
async fn send_openai_compatible(
    client: &reqwest::Client,
    provider: &ProviderConfig,
    model_id: &str,
    messages: &[ChatMessage],
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let api_messages: Vec<Value> = messages
        .iter()
        .map(|m| {
            json!({
                "role": m.role,
                "content": m.content,
            })
        })
        .collect();

    let body = json!({
        "model": model_id,
        "messages": api_messages,
        "stream": false,
    });

    let response = client
        .post(format!("{}/chat/completions", provider.api_base))
        .header("Authorization", format!("Bearer {}", provider.api_key))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = response.text().await.unwrap_or_default();
        return Err(format!("Provider error ({}): {}", status, error_text).into());
    }

    let json: Value = response.json().await?;
    let content = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .to_string();

    Ok(content)
}

/// Anthropic Messages API
async fn send_anthropic(
    client: &reqwest::Client,
    provider: &ProviderConfig,
    model_id: &str,
    messages: &[ChatMessage],
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    // Anthropic requires system message separate from conversation
    let system_msg = messages
        .iter()
        .find(|m| m.role == "system")
        .map(|m| m.content.clone());

    let api_messages: Vec<Value> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| {
            json!({
                "role": m.role,
                "content": m.content,
            })
        })
        .collect();

    let mut body = json!({
        "model": model_id,
        "messages": api_messages,
        "max_tokens": 4096,
        "stream": false,
    });

    if let Some(system) = system_msg {
        body["system"] = json!(system);
    }

    let response = client
        .post(format!("{}/messages", provider.api_base))
        .header("x-api-key", &provider.api_key)
        .header("anthropic-version", "2023-06-01")
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = response.text().await.unwrap_or_default();
        return Err(format!("Anthropic error ({}): {}", status, error_text).into());
    }

    let json: Value = response.json().await?;
    let content = json["content"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_string();

    Ok(content)
}

/// Stream tokens from the appropriate provider
pub async fn stream_from_provider(
    client: &reqwest::Client,
    model_id: &str,
    history: &[Message],
    api_key_override: Option<String>,
) -> Result<Pin<Box<dyn Stream<Item = Result<String, Box<dyn std::error::Error + Send + Sync>>> + Send>>, Box<dyn std::error::Error + Send + Sync>> {
    let provider = resolve_provider(model_id, api_key_override.as_deref())
        .ok_or_else(|| format!("Unknown model: {}", model_id))?;

    if provider.api_key.is_empty() && provider.id != "local" {
        return Err(format!(
            "No API key configured for provider '{}'. Add one in Settings or set the {}_API_KEY environment variable.",
            provider.id,
            provider.id.to_uppercase()
        ).into());
    }

    let messages: Vec<ChatMessage> = history
        .iter()
        .map(|m| ChatMessage { role: m.role.clone(), content: m.content.clone() })
        .collect();

    match provider.id.as_str() {
        "openai" | "deepseek" | "local" => stream_openai_compatible(client, &provider, model_id, &messages).await,
        "anthropic" => stream_anthropic(client, &provider, model_id, &messages).await,
        _ => Err(format!("Unsupported provider for streaming: {}", provider.id).into()),
    }
}

async fn stream_openai_compatible(
    client: &reqwest::Client,
    provider: &ProviderConfig,
    model_id: &str,
    messages: &[ChatMessage],
) -> Result<Pin<Box<dyn Stream<Item = Result<String, Box<dyn std::error::Error + Send + Sync>>> + Send>>, Box<dyn std::error::Error + Send + Sync>> {
    let api_messages: Vec<Value> = messages.iter().map(|m| json!({"role": m.role, "content": m.content})).collect();
    let body = json!({"model": model_id, "messages": api_messages, "stream": true});

    let response = client
        .post(format!("{}/chat/completions", provider.api_base))
        .header("Authorization", format!("Bearer {}", provider.api_key))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await?;

    if !response.status().is_success() {
        let status = response.status();
        let err = response.text().await.unwrap_or_default();
        return Err(format!("Provider error ({}): {}", status, err).into());
    }

    let byte_stream = response.bytes_stream();
    let token_stream = async_stream::stream! {
        use futures::StreamExt;
        let mut buffer = String::new();
        let mut stream = Box::pin(byte_stream);
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    buffer.push_str(&String::from_utf8_lossy(&bytes));
                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim().to_string();
                        buffer = buffer[pos + 1..].to_string();
                        if let Some(data) = line.strip_prefix("data: ") {
                            if data == "[DONE]" { break; }
                            if let Ok(parsed) = serde_json::from_str::<Value>(data) {
                                if let Some(token) = parsed["choices"][0]["delta"]["content"].as_str() {
                                    if !token.is_empty() {
                                        yield Ok(token.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => { yield Err(Box::new(e) as Box<dyn std::error::Error + Send + Sync>); break; }
            }
        }
    };
    Ok(Box::pin(token_stream))
}

async fn stream_anthropic(
    client: &reqwest::Client,
    provider: &ProviderConfig,
    model_id: &str,
    messages: &[ChatMessage],
) -> Result<Pin<Box<dyn Stream<Item = Result<String, Box<dyn std::error::Error + Send + Sync>>> + Send>>, Box<dyn std::error::Error + Send + Sync>> {
    let system_msg = messages.iter().find(|m| m.role == "system").map(|m| m.content.clone());
    let api_messages: Vec<Value> = messages.iter().filter(|m| m.role != "system").map(|m| json!({"role": m.role, "content": m.content})).collect();
    let mut body = json!({"model": model_id, "messages": api_messages, "max_tokens": 4096, "stream": true});
    if let Some(system) = system_msg { body["system"] = json!(system); }

    let response = client
        .post(format!("{}/messages", provider.api_base))
        .header("x-api-key", &provider.api_key)
        .header("anthropic-version", "2023-06-01")
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await?;

    if !response.status().is_success() {
        let status = response.status();
        let err = response.text().await.unwrap_or_default();
        return Err(format!("Anthropic error ({}): {}", status, err).into());
    }

    let byte_stream = response.bytes_stream();
    let token_stream = async_stream::stream! {
        use futures::StreamExt;
        let mut buffer = String::new();
        let mut stream = Box::pin(byte_stream);
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    buffer.push_str(&String::from_utf8_lossy(&bytes));
                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim().to_string();
                        buffer = buffer[pos + 1..].to_string();
                        if let Some(data) = line.strip_prefix("data: ") {
                            if let Ok(parsed) = serde_json::from_str::<Value>(data) {
                                if parsed["type"] == "content_block_delta" {
                                    if let Some(token) = parsed["delta"]["text"].as_str() {
                                        if !token.is_empty() { yield Ok(token.to_string()); }
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => { yield Err(Box::new(e) as Box<dyn std::error::Error + Send + Sync>); break; }
            }
        }
    };
    Ok(Box::pin(token_stream))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_model_is_listed_and_mapped() {
        let models = get_available_models();
        assert!(models.iter().any(|m| m.id == "local-model" && m.provider == "local"));
        assert_eq!(provider_for_model("local-model"), Some("local"));
        assert_eq!(provider_for_model("gpt-4o"), Some("openai"));
        assert_eq!(provider_for_model("nope"), None);
    }

    #[test]
    fn local_provider_uses_lm_studio_base_and_needs_no_key() {
        // Default base URL when LOCAL_LLM_BASE_URL is unset.
        std::env::remove_var("LOCAL_LLM_BASE_URL");
        std::env::remove_var("LOCAL_LLM_API_KEY");
        let cfg = resolve_provider("local-model", None).expect("local resolves");
        assert_eq!(cfg.api_base, "http://127.0.0.1:1234/v1");
        // Local must not demand a key — the empty-key gate skips it.
        assert!(cfg.api_key.is_empty());
    }
}
