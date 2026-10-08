//! Node-compatible secret encryption.
//!
//! The Node API stores project secrets as `iv.tag.ciphertext` where each part is
//! unpadded base64url, AES-256-GCM, a 12-byte IV, and a 16-byte tag. The key is
//! `sha256(passphrase)`. This module reproduces that format so the Rust service
//! can read the same `projects` rows.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine as _;
use sha2::{Digest, Sha256};

const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;

fn derive_key(secret: &str) -> [u8; 32] {
    let digest = Sha256::digest(secret.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

pub fn encrypt_secret(plaintext: &str, encryption_key: &str) -> Result<String, String> {
    let key = derive_key(encryption_key);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let mut iv = [0u8; IV_LEN];
    // rand 0.8: fill via OsRng.
    use rand::RngCore;
    rand::rngs::OsRng.fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);
    let mut sealed = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| "encryption failed".to_string())?;
    let tag = sealed.split_off(sealed.len() - TAG_LEN);
    Ok(format!(
        "{}.{}.{}",
        B64.encode(iv),
        B64.encode(tag),
        B64.encode(sealed)
    ))
}

pub fn decrypt_secret(payload: &str, encryption_key: &str) -> Result<String, String> {
    let mut parts = payload.split('.');
    let (iv, tag, ciphertext) = match (parts.next(), parts.next(), parts.next()) {
        (Some(iv), Some(tag), Some(ciphertext))
            if parts.next().is_none()
                && !iv.is_empty()
                && !tag.is_empty()
                && !ciphertext.is_empty() =>
        {
            (iv, tag, ciphertext)
        }
        _ => return Err("invalid encrypted payload".to_string()),
    };
    let iv = B64.decode(iv).map_err(|_| "invalid iv".to_string())?;
    let tag = B64.decode(tag).map_err(|_| "invalid tag".to_string())?;
    let mut ciphertext = B64
        .decode(ciphertext)
        .map_err(|_| "invalid ciphertext".to_string())?;
    if iv.len() != IV_LEN || tag.len() != TAG_LEN {
        return Err("invalid encrypted payload length".to_string());
    }
    ciphertext.extend_from_slice(&tag);
    let key = derive_key(encryption_key);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&iv), ciphertext.as_ref())
        .map_err(|_| "decryption failed".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "invalid utf8".to_string())
}

pub fn random_token(bytes: usize) -> String {
    use rand::RngCore;
    let mut buf = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    B64.encode(buf)
}

pub fn token_hash(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    B64.encode(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ciphertext produced by the Node API for the same key and plaintext.
    const NODE_VECTOR: &str = "ob4Q7PxpgXsW-j6l.a2_WfyNHnqEADyfcdZj3JQ.bhV4_zmkcRFts5UaAFKNc3kyNVGm88djHtTZV5X6y-3eUcNdhRAUiWw";
    const KEY: &str = "test-encryption-key";

    #[test]
    fn decrypts_what_node_encrypted() {
        let plaintext = decrypt_secret(NODE_VECTOR, KEY).unwrap();
        assert_eq!(plaintext, r#"{"gitlab":{"accessToken":"glpat-secret"}}"#);
    }

    #[test]
    fn round_trips() {
        let payload = encrypt_secret("hello world", "another-key").unwrap();
        assert_eq!(
            decrypt_secret(&payload, "another-key").unwrap(),
            "hello world"
        );
        assert!(decrypt_secret(&payload, "wrong-key").is_err());
    }

    #[test]
    fn rejects_malformed_payload() {
        assert!(decrypt_secret("", KEY).is_err());
        assert!(decrypt_secret("a.b", KEY).is_err());
        assert!(decrypt_secret("a.b.c.d", KEY).is_err());
    }
}
