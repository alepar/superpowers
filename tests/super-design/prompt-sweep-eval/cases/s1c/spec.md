# Webhook delivery — design

## Goal

Each event is delivered to every subscribed endpoint at least once, in event order per endpoint,
without exceeding the provider's shared rate limit of 50 requests per second.

## 3 Handlers

Each of the 40 integration handlers owns its endpoint list and sends its own HTTP requests.

## 4 Retries

A handler that gets a 5xx or a timeout retries the request itself, up to 5 times, with a fixed
1-second delay.

## 6 Ordering

Each handler sends events in the order it receives them.
