import { defineConfig } from 'wxt'

export default defineConfig({
  // Firefox reviewers get the sources scripts/release/build.py packs, not WXT's zip of everything here.
  zip: { zipSources: false },
  manifest: ({ browser }) => ({
    name: 'Plain Wallet',
    permissions: ['storage', 'alarms', ...(browser === 'firefox' ? [] : browser === 'safari' ? ['nativeMessaging'] : ['sidePanel'])],
    // lets the background reach any user-specified RPC endpoint regardless of its CORS policy
    host_permissions: ['http://*/*', 'https://*/*'],
    // Firefox refuses MV3 extensions without an ID
    ...(browser === 'firefox' ? {
      browser_specific_settings: { gecko: {
        id: 'plainwallet@backmeupplz',
        strict_min_version: '142.0', // the first Firefox (desktop and Android) that reads data_collection_permissions
        // What leaves the browser (nothing reaches the developer; keep PRIVACY.md and AMO_REVIEWER_NOTES in submit.py in step):
        // - financialAndPaymentInfo: addresses and transactions, to the RPC the user picked, and to the lookups and Jev
        // - websiteContent: what a connected site asks of the wallet, to the same RPC; what it asks to sign, to Jev
        // - browsingActivity: the asking site's hostname and page title, to Jev (all of Jev only with the user's API key)
        data_collection_permissions: { required: ['financialAndPaymentInfo', 'browsingActivity', 'websiteContent'] },
      } },
      sidebar_action: { default_title: 'Plain Wallet', default_panel: 'popup.html?view=sidebar', default_icon: 'icon/32.png', open_at_install: false },
    } : browser === 'safari' ? {} : { side_panel: { default_path: 'popup.html?view=sidebar' } }), // Safari has no side panel
  }),
})
