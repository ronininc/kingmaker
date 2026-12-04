# Wing: crm
## Room: payments
<!-- km {"tags":["payments","k-pay","refund","invoice"],"roles":["reasoning","coder"]} -->
### Drawer: refund-flow-canonical
<!-- km {"authority":"reference","bench":0.95,"keys":["refund","payment"]} -->
When a refund is requested on a payment, first confirm the payment settled, then reverse the payment through the same rail, then note the refund on the invoice. A refund on an unsettled payment is a cancellation, not a refund.
### Drawer: invoice-numbering
<!-- km {"keys":["invoice","numbering"]} -->
Invoices are numbered per year with a zero padded sequence. Never reuse an invoice number, even for a voided invoice; void by annotation, not deletion.
## Room: outreach
<!-- km {"tags":["outreach","email","sequence"],"roles":["writer"]} -->
### Drawer: first-touch
<!-- km {"keys":["outreach","email"]} -->
A first touch email names the recipient's own pipeline problem in the first line and asks one question. No feature list survives the first touch.
