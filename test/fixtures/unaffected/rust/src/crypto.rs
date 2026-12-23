use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, AeadCore, KeyInit, OsRng},
};

/// A fresh nonce per message, stored in front of the ciphertext.
pub fn seal(key: &[u8; 32], plaintext: &[u8]) -> Option<Vec<u8>> {
    let cipher = Aes256Gcm::new(key.into());
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let ciphertext = cipher.encrypt(&nonce, plaintext).ok()?;
    Some([nonce.as_slice(), &ciphertext].concat())
}

pub fn open(key: &[u8; 32], message: &[u8]) -> Option<Vec<u8>> {
    let (nonce, ciphertext) = message.split_at_checked(12)?;
    Aes256Gcm::new(key.into()).decrypt(Nonce::from_slice(nonce), ciphertext).ok()
}

/// Two-round signing. The nonces are secret shares, the message is whatever the group agreed on.
pub struct Session {
    pub_nonces: Vec<[u8; 66]>,
    message: Vec<u8>,
}

impl Session {
    pub fn sign(&self, secret: &[u8; 32], sec_nonce: [u8; 64]) -> [u8; 32] {
        let mut share = [0; 32];
        for (index, byte) in share.iter_mut().enumerate() {
            *byte = secret[index] ^ sec_nonce[index] ^ self.message[index % self.message.len()];
        }
        share
    }

    pub fn run(&self, secret: &[u8; 32], nonce: [u8; 64]) -> Option<[u8; 32]> {
        (!self.pub_nonces.is_empty()).then(|| self.sign(secret, nonce))
    }
}

pub fn mine(header: &[u8], difficulty: u32, hash: impl Fn(&[u8]) -> u64) -> u64 {
    (0..).find(|nonce: &u64| hash(&[header, &nonce.to_le_bytes()].concat()).leading_zeros() >= difficulty).unwrap_or(0)
}
