/// The program's own nonce accounts share names with the runtime's, not behaviour.
pub enum State {
    Empty,
    Active(u64),
}

impl State {
    pub fn read(data: &[u8]) -> Self {
        match data.first_chunk::<8>() {
            Some(bytes) => State::Active(u64::from_le_bytes(*bytes)),
            None => State::Empty,
        }
    }
}

pub fn advance_nonce_account(data: &mut [u8], current: u64) {
    data[..8].copy_from_slice(&(current + 1).to_le_bytes());
}

pub fn create_nonce_account(data: &mut [u8]) {
    advance_nonce_account(data, 0);
}
