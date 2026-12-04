# Solomon Chrome Connector data handling

This private development extension reads visible Gmail list previews, Drive listings, and Calendar schedule entries only when a connected local Solomon backend requests a supported read. It checks the selected email against Google's visible account control before returning page content.

The selected email and connection status are stored in Chrome extension local storage. Preview content is returned to Solomon running on this Mac using native messaging, or the localhost fallback. This extension has no analytics and does not automatically send Google preview content to a cloud AI service. If you enable Claude or ChatGPT helpers, Solomon's bounded, redacted task prompt is submitted to that provider in a fresh chat. The provider receives that prompt and may retain the chat under your account settings. The reply returns to Solomon for local checks. Google's own pages continue to communicate with Google normally. Solomon's application may retain conversation output according to its local storage settings; its read receipt stores content/account/query hashes rather than raw preview text.

Disconnect stops further polling through this extension. It does not delete existing conversation output in Solomon or sign you out of Google. The extension does not read passwords, authentication cookies, or verification codes. It has no Google-account sending or editing operation. The helper operation sends a prompt to the selected AI website; it does not send business emails or messages.

This is a local development disclosure, not a published privacy-policy URL or evidence of Chrome Web Store approval.
