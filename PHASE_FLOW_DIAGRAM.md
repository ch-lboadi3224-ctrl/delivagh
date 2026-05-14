# Phase Flow Diagrams

## Complete Checkout Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                         CUSTOMER JOURNEY                         │
└─────────────────────────────────────────────────────────────────┘

┌──────────────┐
│ Customer     │
│ sends "hi"   │
└──────┬───────┘
       │
       ▼
┌──────────────────────┐
│ Business Selection   │
│ (Interactive List)   │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Name Confirmation    │
│ phase: name_confirm  │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Check Last Order     │
│ last_order_items?    │
└──────┬───────────────┘
       │
       ├─── YES ──────────────────────────────────────┐
       │                                               │
       │                                               ▼
       │                                    ┌──────────────────────┐
       │                                    │ Order Again Prompt   │
       │                                    │ [Yes] [No]           │
       │                                    └──────┬───────────────┘
       │                                           │
       │                                           ├─── YES ───┐
       │                                           │           │
       │                                           │           ▼
       │                                           │    ┌──────────────────┐
       │                                           │    │ Rebuild Cart     │
       │                                           │    │ from last order  │
       │                                           │    └──────┬───────────┘
       │                                           │           │
       │                                           │           ▼
       │                                           │    ┌──────────────────┐
       │                                           │    │ checkout_confirm │
       │                                           │    └──────┬───────────┘
       │                                           │           │
       │                                           ▼           │
       │                                    ┌──────────────────┘
       │                                    │
       ▼                                    ▼
┌──────────────────────┐           ┌──────────────────────┐
│ Welcome Message      │           │ Show Menu            │
│ phase: idle          │           │ phase: browsing      │
└──────┬───────────────┘           └──────┬───────────────┘
       │                                   │
       │                                   │
       └───────────────┬───────────────────┘
                       │
                       ▼
              ┌──────────────────────┐
              │ Customer types       │
              │ "menu"               │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Show Menu List       │
              │ (Interactive List)   │
              │ phase: browsing      │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Customer selects     │
              │ item from list       │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Ask Quantity         │
              │ "How many X?"        │
              │ phase: item_qty      │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Customer types       │
              │ quantity (e.g. "2")  │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Add to Cart          │
              │ Show cart summary    │
              │ phase: browsing      │
              └──────┬───────────────┘
                     │
                     ├─── Add more? ───┐
                     │                 │
                     │                 ▼
                     │          ┌──────────────────┐
                     │          │ Type "menu"      │
                     │          │ again            │
                     │          └──────┬───────────┘
                     │                 │
                     │                 └─────────────┐
                     │                               │
                     ▼                               │
              ┌──────────────────────┐               │
              │ Customer types       │◄──────────────┘
              │ "checkout"           │
              └──────┬───────────────┘
                     │
                     ▼
              ┌──────────────────────┐
              │ Check Active Order   │
              └──────┬───────────────┘
                     │
                     ├─── Active Order? ───┐
                     │                      │
                     │ NO                   │ YES
                     │                      │
                     ▼                      ▼
              ┌──────────────────────┐  ┌──────────────────────┐
              │ Checkout Confirm     │  │ Active Order Block   │
              │ [Confirm] [Change]   │  │ [Check] [Cancel]     │
              │ [Cancel]             │  │ [Keep]               │
              │ phase:               │  └──────────────────────┘
              │ checkout_confirm     │
              └──────┬───────────────┘
                     │
                     ├─── Confirm ───┐
                     │                │
                     ▼                │
              ┌──────────────────────┐│
              │ Delivery Type        ││
              │ [Pickup] [Delivery]  ││
              │ phase:               ││
              │ delivery_type        ││
              └──────┬───────────────┘│
                     │                │
                     ├─── Pickup ────┐│
                     │               ││
                     │ Delivery      ││
                     │               ││
                     ▼               ││
              ┌──────────────────────┐│
              │ Ask Address          ││
              │ "What's your         ││
              │ delivery address?"   ││
              │ phase: address       ││
              └──────┬───────────────┘│
                     │                │
                     ▼                │
              ┌──────────────────────┐│
              │ Customer types       ││
              │ address (e.g.        ││
              │ "Platinum")          ││
              └──────┬───────────────┘│
                     │                │
                     └────────┬───────┘
                              │
                              ▼
                       ┌──────────────────────┐
                       │ Payment Method       │
                       │ [MoMo] [Cash]        │
                       │ phase:               │
                       │ payment_method       │
                       └──────┬───────────────┘
                              │
                              ├─── MoMo ──────┐
                              │               │
                              │ Cash          │
                              │               │
                              ▼               │
                       ┌──────────────────────┐│
                       │ Ask Contact Phone    ││
                       │ [Same as WA]         ││
                       │ [Different]          ││
                       │ phase:               ││
                       │ contact_phone        ││
                       └──────┬───────────────┘│
                              │                │
                              │                │
                              ▼                │
                       ┌──────────────────────┐│
                       │ Place Order          ││
                       │ phase:               ││
                       │ order_placed         ││
                       └──────┬───────────────┘│
                              │                │
                              ▼                │
                       ┌──────────────────────┐│
                       │ Order Confirmation   ││
                       │ "✅ Order placed!"   ││
                       └──────┬───────────────┘│
                              │                │
                              ▼                │
                       ┌──────────────────────┐│
                       │ Reset to Idle        ││
                       │ phase: idle          ││
                       └──────────────────────┘│
                              │                │
                              └────────────────┘
                              │
                              ▼
                       ┌──────────────────────┐
                       │ MoMo Number          │
                       │ [Same as WA]         │
                       │ [Different]          │
                       │ phase:               │
                       │ momo_number          │
                       └──────┬───────────────┘
                              │
                              ├─── Same ──────┐
                              │               │
                              │ Different     │
                              │               │
                              ▼               │
                       ┌──────────────────────┐│
                       │ Ask MoMo Number      ││
                       │ "What's your MoMo    ││
                       │ number?"             ││
                       │ phase:               ││
                       │ momo_number_input    ││
                       └──────┬───────────────┘│
                              │                │
                              ▼                │
                       ┌──────────────────────┐│
                       │ Validate Number      ││
                       │ (0XXXXXXXXX or       ││
                       │ 233XXXXXXXXX)        ││
                       └──────┬───────────────┘│
                              │                │
                              └────────┬───────┘
                                       │
                                       ▼
                                ┌──────────────────────┐
                                │ Contact Phone        │
                                │ [Same as WA]         │
                                │ [Same as MoMo]       │
                                │ [Different]          │
                                │ phase:               │
                                │ contact_phone        │
                                └──────┬───────────────┘
                                       │
                                       ├─── Same ──────┐
                                       │               │
                                       │ Different     │
                                       │               │
                                       ▼               │
                                ┌──────────────────────┐│
                                │ Ask Contact Phone    ││
                                │ "What number should  ││
                                │ we call you on?"     ││
                                │ phase:               ││
                                │ contact_phone_input  ││
                                └──────┬───────────────┘│
                                       │                │
                                       ▼                │
                                ┌──────────────────────┐│
                                │ Validate Number      ││
                                └──────┬───────────────┘│
                                       │                │
                                       └────────┬───────┘
                                                │
                                                ▼
                                         ┌──────────────────────┐
                                         │ Place Order          │
                                         │ phase:               │
                                         │ order_placed         │
                                         └──────┬───────────────┘
                                                │
                                                ▼
                                         ┌──────────────────────┐
                                         │ Order Confirmation   │
                                         │ "✅ Order placed!"   │
                                         └──────┬───────────────┘
                                                │
                                                ▼
                                         ┌──────────────────────┐
                                         │ Reset to Idle        │
                                         │ phase: idle          │
                                         └──────────────────────┘
```

## Routing Decision Tree

```
┌─────────────────────────────────────────────────────────────────┐
│                      INCOMING MESSAGE                            │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌──────────────────────┐
                    │ Load Session         │
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Check Routing Rules  │
                    └──────┬───────────────┘
                           │
                           │
        ┌──────────────────┼──────────────────┐
        │                  │                  │
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│ Rule 1:       │  │ Rule 2:       │  │ Rule 3:       │
│ Button?       │  │ Text Choice?  │  │ Active Phase? │
│ (ai_btn_*)    │  │ (awaiting=T)  │  │ (not idle/    │
└───┬───────────┘  └───┬───────────┘  │  browsing)    │
    │                  │              └───┬───────────┘
    │ YES              │ YES              │ YES
    │                  │                  │
    ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│ handleButton  │  │ handleText    │  │ handleActive  │
│ Payload       │  │ Choice        │  │ Phase         │
└───┬───────────┘  └───┬───────────┘  └───┬───────────┘
    │                  │                  │
    │                  │                  │
    └──────────────────┼──────────────────┘
                       │
                       ▼
                ┌──────────────────────┐
                │ Save Session         │
                └──────┬───────────────┘
                       │
                       ▼
                ┌──────────────────────┐
                │ Send Reply           │
                └──────────────────────┘
                       │
                       ▼
                ┌──────────────────────┐
                │ Done                 │
                └──────────────────────┘

    NO (all rules)
        │
        ▼
┌───────────────┐
│ handleIdle    │
│ Browsing      │
└───┬───────────┘
    │
    ▼
┌───────────────┐
│ Check         │
│ Commands:     │
│ - menu        │
│ - checkout    │
│ - hi          │
│ - status      │
└───┬───────────┘
    │
    ▼
┌───────────────┐
│ Process       │
│ Command       │
└───────────────┘
```

## Button Payload Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                    BUTTON CLICK EVENT                            │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌──────────────────────┐
                    │ WhatsApp sends       │
                    │ interactive reply    │
                    │ with button ID       │
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Parse button ID      │
                    │ ai_btn_0_confirm_order│
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Extract slug         │
                    │ "confirm_order"      │
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Switch on slug       │
                    └──────┬───────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        │                  │                  │
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│ confirm_order │  │ pickup        │  │ pay_momo      │
│ → delivery_   │  │ → payment_    │  │ → momo_       │
│   type        │  │   method      │  │   number      │
└───────────────┘  └───────────────┘  └───────────────┘

        │                  │                  │
        └──────────────────┼──────────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Update session       │
                    │ - Set phase          │
                    │ - Update fields      │
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Build reply          │
                    │ - Text message       │
                    │ - Buttons (if any)   │
                    └──────┬───────────────┘
                           │
                           ▼
                    ┌──────────────────────┐
                    │ Return result        │
                    └──────────────────────┘
```

## Session State Lifecycle

```
┌─────────────────────────────────────────────────────────────────┐
│                      SESSION LIFECYCLE                           │
└─────────────────────────────────────────────────────────────────┘

┌──────────────┐
│ New Customer │
│ (no session) │
└──────┬───────┘
       │
       ▼
┌──────────────────────┐
│ Create Session       │
│ - phone_number       │
│ - business_name      │
│ - phase: idle        │
│ - cart: []           │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Active Session       │
│ - phase changes      │
│ - cart updates       │
│ - fields populate    │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Order Placed         │
│ - phase: order_placed│
│ - save to history    │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Reset Session        │
│ - phase: idle        │
│ - cart: []           │
│ - clear checkout     │
│ - keep identity      │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Ready for Next Order │
│ - last_order_items   │
│ - last_order_total   │
│ - last_order_name    │
└──────────────────────┘
```

## Error Handling Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                      ERROR SCENARIOS                             │
└─────────────────────────────────────────────────────────────────┘

┌──────────────────────┐
│ Invalid Input        │
└──────┬───────────────┘
       │
       ├─── Invalid Quantity ───┐
       │                        │
       ├─── Invalid Phone ──────┤
       │                        │
       ├─── Empty Address ──────┤
       │                        │
       └─── Unknown Command ────┤
                                │
                                ▼
                         ┌──────────────────────┐
                         │ Send Error Message   │
                         │ - Keep phase same    │
                         │ - Re-ask question    │
                         └──────┬───────────────┘
                                │
                                ▼
                         ┌──────────────────────┐
                         │ Wait for Retry       │
                         └──────────────────────┘

┌──────────────────────┐
│ Button Send Failed   │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Fallback to Text     │
│ - Build numbered list│
│ - Set awaiting_text_ │
│   choice = true      │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Customer replies     │
│ with number          │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Map to button ID     │
│ - Parse number       │
│ - Get button slug    │
│ - Process as button  │
└──────────────────────┘

┌──────────────────────┐
│ Database Error       │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Log Error            │
│ - Console log        │
│ - Sentry (if setup)  │
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ Send Generic Error   │
│ "Sorry, something    │
│ went wrong..."       │
└──────────────────────┘
```

---

**Legend**:
- `┌─┐` = Process/State
- `│` = Flow direction
- `▼` = Next step
- `├─` = Decision branch
- `[Button]` = Interactive button
- `phase: X` = Current phase state
