//! Device services of the shipped app that do not need Tauri.

use crate::KeyStore;

/// The Gemini key in Windows Credential Manager (per user, encrypted by the OS),
/// under the app's own name or, for `vto-web`, one of [`CredentialStore::for_folder`].
pub struct CredentialStore {
    #[cfg_attr(not(windows), allow(dead_code))]
    target: String,
}

const TARGET: &str = "video-translate-overlay/gemini-api-key";

impl Default for CredentialStore {
    fn default() -> Self {
        CredentialStore { target: TARGET.into() }
    }
}

impl CredentialStore {
    fn youtube_store(&self) -> Self {
        CredentialStore { target: self.target.replace("gemini-api-key", "youtube-data-api-key") }
    }

    /// The key of the app whose data is in `folder`: a fresh folder starts with none.
    pub fn for_folder(folder: &std::path::Path) -> Self {
        use sha2::{Digest, Sha256};
        let path = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
        let h: String = Sha256::digest(path.to_string_lossy().as_bytes())[..8].iter().map(|b| format!("{b:02x}")).collect();
        CredentialStore { target: format!("{TARGET}/{h}") }
    }
}

#[cfg(windows)]
mod cred {
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Security::Credentials::*;

    impl super::KeyStore for super::CredentialStore {
        fn youtube(&self) -> Option<Box<dyn super::KeyStore>> { Some(Box::new(self.youtube_store())) }

        fn get(&self) -> Result<Option<String>, String> {
            let target = HSTRING::from(&self.target);
            let mut p: *mut CREDENTIALW = std::ptr::null_mut();
            unsafe {
                if CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut p).is_err() {
                    return Ok(None); // not found (or unreadable): no key
                }
                let c = &*p;
                let blob = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec();
                CredFree(p as *const _);
                Ok(Some(String::from_utf8(blob).map_err(|_| "stored key is not UTF-8".to_string())?))
            }
        }

        fn set(&self, key: &str) -> Result<(), String> {
            let mut target: Vec<u16> = self.target.encode_utf16().chain([0]).collect();
            let mut blob = key.as_bytes().to_vec();
            let c = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: PWSTR(target.as_mut_ptr()),
                CredentialBlobSize: blob.len() as u32,
                CredentialBlob: blob.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            unsafe { CredWriteW(&c, 0) }.map_err(|e| format!("Credential Manager: {e}"))
        }

        fn delete(&self) -> Result<(), String> {
            let target = HSTRING::from(&self.target);
            let _ = unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) };
            Ok(())
        }
    }
}

// Where no secure store is bound (Android has its own, `android.rs`), a key is
// refused rather than written in plain text.
#[cfg(not(any(windows, target_vendor = "apple")))]
impl KeyStore for CredentialStore {
    fn youtube(&self) -> Option<Box<dyn KeyStore>> { Some(Box::new(self.youtube_store())) }
    fn get(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set(&self, _key: &str) -> Result<(), String> {
        Err("no secure key store on this platform yet".into())
    }
    fn delete(&self) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(target_vendor = "apple")]
impl KeyStore for CredentialStore {
    fn youtube(&self) -> Option<Box<dyn KeyStore>> { Some(Box::new(self.youtube_store())) }

    fn get(&self) -> Result<Option<String>, String> {
        use security_framework::passwords::{generic_password, PasswordOptions};
        match generic_password(PasswordOptions::new_generic_password("dev.vto.overlay", &self.target)) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| "stored key is not UTF-8".into()),
            Err(error) if error.code() == -25300 => Ok(None), // errSecItemNotFound
            Err(error) => Err(format!("Keychain: {error}")),
        }
    }

    fn set(&self, key: &str) -> Result<(), String> {
        security_framework::passwords::set_generic_password("dev.vto.overlay", &self.target, key.as_bytes())
            .map_err(|error| format!("Keychain: {error}"))
    }

    fn delete(&self) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password("dev.vto.overlay", &self.target) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(error) => Err(format!("Keychain: {error}")),
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod apple_tests {
    use super::*;

    #[test]
    fn keychain_roundtrip_keeps_services_and_profiles_separate() {
        let folder = std::env::temp_dir().join(format!("vto-keychain-{}", std::process::id()));
        let store = CredentialStore::for_folder(&folder);
        let youtube = store.youtube().unwrap();
        let other = CredentialStore::for_folder(&folder.join("other"));
        store.delete().unwrap();
        youtube.delete().unwrap();
        assert_eq!(store.get().unwrap(), None);
        store.set("test-gemini").unwrap();
        youtube.set("test-youtube").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("test-gemini"));
        assert_eq!(youtube.get().unwrap().as_deref(), Some("test-youtube"));
        assert_eq!(other.get().unwrap(), None);
        store.set("replacement").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("replacement"));
        store.delete().unwrap();
        store.delete().unwrap();
        assert_eq!(store.get().unwrap(), None);
        assert_eq!(youtube.get().unwrap().as_deref(), Some("test-youtube"));
        youtube.delete().unwrap();
    }
}
