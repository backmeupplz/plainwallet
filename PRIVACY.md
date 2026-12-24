# Privacy policy

Plain Wallet has no servers, accounts, analytics or telemetry. Its developer receives no data from it.

**Stored on your device only.** Your seed phrases and private keys, encrypted with your password, plus your account addresses, nicknames, networks, tokens and connected sites. Uninstalling the extension or resetting the wallet deletes them. The Mac app and its Safari extension are the exception: deleting the app leaves their shared data in `~/Library/Group Containers/ACWP4F58HZ.com.borodutch.plainwallet`, so reset the wallet first.

**Sent over the network, only to do what you ask:**

- To the RPC endpoint of the selected network (a public endpoint by default, or one you or a site you approved configured): your address, to read balances, the transactions you sign, to broadcast them, and the blockchain requests that websites you connected make through the wallet. That provider also sees your IP address.
- To websites you connect: the address of the account you connected, and the signatures and transaction hashes you approve.
- To DeBank, only when you click the history button: your address, in the page it opens.
- To your mail app, only when you choose Send feedback: an email to us naming the app and its version, your system, device model and language, which you read before you send it. Nothing from your wallet is in it.
- Android and iOS apps only: what you type in the address bar, if it isn't a web address, to DuckDuckGo as a search. The sites you open see what any browser would show them. Favorite sites stay on your device.
- To the same RPC, each transaction you review, to simulate it before you approve.
- Only if you enter a Jev API key in Settings, for each transaction or signature you review:
  - to Blockscout (on Ethereum, Base, Arbitrum, OP Mainnet and Polygon): the addresses of the contract called and of whoever gets to spend your tokens, to look up whether they are verified, how old they are and whether they are flagged;
  - to Sourcify (sourcify.dev): the first 4 bytes of the calldata, to name the function called when its contract isn't verified;
  - to TypeSafe (api.typesafe.ai), with your key: the network, the site's hostname and page title, the recipient, value, the wallet's description of the call, the simulation result and lookups, or the message or typed data you are asked to sign.

  Each of them also sees your IP address.

Nothing is sold or shared with anyone else, or used for anything other than running the wallet.

Questions: email plainwallet@borodutch.com, or open an issue at https://github.com/backmeupplz/plainwallet/issues.
