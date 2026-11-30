-- Per-sender send-slot reservation. Redis runs a Lua script as one uninterrupted step, so no two
-- workers can ever get the same slot or push a window over its limit.
--
-- Instead of answering "too soon, try again later" (which makes every waiting job wake up and ask
-- again), the script RESERVES the sender's next free send time and returns it. Each job is then
-- delayed exactly once, to exactly its slot, and slots come out in arrival order.
--
-- KEYS[1]  next:{senderId}      earliest time (ms) the sender's next email may go out
-- ARGV[1]  rl:{senderId}:       counter key prefix; the window number is appended
-- ARGV[2]  hourlyLimit          max sends per window for this sender
-- ARGV[3]  minGapMs             minimum time between two sends from this sender
-- ARGV[4]  windowMs             window length (3600000 = one hour)
--
-- Returns {slotMs, window, nowMs, capHit}
--   slotMs  when this email may be sent (== nowMs if it can go right away)
--   window  the window the slot was counted in (pass it back to refund the slot)
--   capHit  1 if a full window was skipped (the email spills to a later window: alert-worthy)
--
-- Keys: every key carries the {senderId} hash tag, so in Redis Cluster they all live in one slot.
-- The counter key is built here (the window isn't known in advance), which single-node Redis and a
-- cluster both accept as long as the key shares the hash tag of KEYS[1].

local time = redis.call('TIME')                       -- server clock: all workers agree on "now"
local nowMs = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local limit = tonumber(ARGV[2])
local gapMs = tonumber(ARGV[3])
local windowMs = tonumber(ARGV[4])

local slot = math.max(nowMs, tonumber(redis.call('GET', KEYS[1]) or '0'))
local capHit = 0

for _ = 1, 10000 do                                   -- guard: never loop forever
  local window = math.floor(slot / windowMs)
  local counterKey = ARGV[1] .. window
  if tonumber(redis.call('GET', counterKey) or '0') < limit then
    redis.call('INCR', counterKey)
    -- keep the counter until its window is over (+1 window so late refunds still find it)
    redis.call('PEXPIREAT', counterKey, (window + 2) * windowMs)
    -- the next email from this sender can't go before slot + gap; forget it once that's long past
    redis.call('SET', KEYS[1], slot + gapMs, 'PXAT', slot + gapMs + windowMs)
    return {slot, window, nowMs, capHit}
  end
  capHit = 1
  slot = (window + 1) * windowMs                      -- window full: first moment of the next one
end

return redis.error_reply('rate limiter: no free slot in the next 10000 windows')
