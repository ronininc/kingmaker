# Wing: crm
## Room: payments
<!-- km {"tags":["payments","k-pay","refund","invoice"],"roles":["reasoning","coder"]} -->
### Drawer: refund-flow-field
<!-- km {"authority":"owner-doctrine","bench":0.40,"keys":["refund","payment"]} -->
From the field: when a refund hits a payment, the owner wants the refund issued the same day the payment clears, the refund noted against the invoice, and the customer told before the refund lands, not after.
