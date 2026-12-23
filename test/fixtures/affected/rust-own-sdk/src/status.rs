/// What the relayer stores until the transaction lands.
pub struct Pending { //~ HIGH `Pending`
    pub nonce_account: String,
    pub signed_transaction: Vec<u8>,
}
