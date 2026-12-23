/// Just enough of an EVM client for `evm.rs`.
pub struct Provider;
pub struct Wallet([u8; 20]);
pub struct Transaction {
    to: [u8; 20],
    value: u64,
    nonce: u64,
}

impl Wallet {
    pub fn address(&self) -> [u8; 20] {
        self.0
    }
}

impl Provider {
    pub fn transaction_count(&self, _: &Wallet) -> u64 {
        0
    }
    pub fn send_transaction(&self, _: &Transaction) {}
}

impl Transaction {
    pub fn new(to: [u8; 20], value: u64, nonce: u64) -> Self {
        Self { to, value, nonce }
    }
    pub fn sign(&mut self, wallet: &Wallet, nonce: u64) {
        self.nonce = nonce.max(self.nonce);
        self.to = wallet.address();
    }
    pub fn encode(&self) -> Vec<u8> {
        [self.to.as_slice(), &self.value.to_be_bytes(), &self.nonce.to_be_bytes()].concat()
    }
}
