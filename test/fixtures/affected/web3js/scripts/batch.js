const { build } = require('./lib');

/** Nothing here says what `rpc` is, but only web3.js has this method. */
module.exports = async (rpc, payer, account, instructions) => {
  const { value } = await rpc.getNonceAndContext(account); //~ HIGH `getNonceAndContext`
  return build(payer, instructions, value.nonce); //~ CRITICAL durable nonce value is used as the blockhash
};
