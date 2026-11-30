-- Atomic per-sender rate limiter. Redis runs a Lua script as one uninterrupted step, so the
-- check and the increment can never interleave between workers (no race, no double booking).
--
-- KEYS[1]  gap:{senderId}          exists while the sender is inside its minimum gap
-- ARGV[1]  rl:{senderId}:          counter key prefix; the window number is appended below
-- ARGV[2]  hourlyLimit             max sends per window for this sender
-- ARGV[3]  minGapMs                minimum time between two sends from this sender
-- ARGV[4]  windowMs                window length (3600000 = one hour)
--
-- Returns {code, waitMs, window}
--   code 0 = allowed (slot counted in `window`)
--   code 1 = too soon: wait `waitMs` (remaining gap)
--   code 2 = window full: `waitMs` until the next window starts
--
-- "now" comes from the Redis server clock, so all workers agree on which window it is,
-- even if their own machine clocks drift apart.

local time = redis.call('TIME')                      -- {seconds, microseconds}
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local windowMs = tonumber(ARGV[4])
local window = math.floor(nowMs / windowMs)
local counterKey = ARGV[1] .. window

local gapLeft = redis.call('PTTL', KEYS[1])          -- -2 when the key does not exist
if gapLeft > 0 then
  return {1, gapLeft, window}
end

local count = tonumber(redis.call('GET', counterKey) or '0')
if count >= tonumber(ARGV[2]) then
  return {2, (window + 1) * windowMs - nowMs, window}
end

redis.call('INCR', counterKey)
-- Keep the counter for two windows, so a late refund still finds it, then let Redis delete it.
redis.call('PEXPIRE', counterKey, windowMs * 2)
local minGapMs = tonumber(ARGV[3])
if minGapMs > 0 then
  redis.call('SET', KEYS[1], '1', 'PX', minGapMs)
end
return {0, 0, window}
