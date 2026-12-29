// Generated from contracts/kernel/v1/schema.json. Do not edit.
export const calendarSlotsSQL = `, settings(mode,capacity,detail) AS (VALUES(?,?,?)),
endpoints AS (
  SELECT c.id,c.updated_at,c.card_type,c.repeat_instance,c.due_at,coalesce(c.generated_by_rule_id,c.parent_id) AS owner,c.trigger_at,
    CASE WHEN c.repeat_instance=1 THEN coalesce(c.trigger_at,c.available_at) ELSE c.available_at END AS starts,
    (c.status='done')*4 + (1-c.flagged)*2 + (c.status<>'in_progress') AS priority
  FROM __ITEMS__ c WHERE c.id IN (SELECT id FROM qualified)
), local_times AS MATERIALIZED (
  SELECT *,
    CASE WHEN substr(starts,12) GLOB '*[Zz+-]*' THEN datetime(starts,/*start*/'localtime') ELSE starts END AS s,
    CASE WHEN substr(due_at,12) GLOB '*[Zz+-]*' THEN datetime(due_at,/*due*/'localtime') ELSE due_at END AS d
  FROM endpoints
), triggers AS (
  -- Consecutive generated minutes share an island. Send only its endpoints
  -- with the rule so hidden instances cannot reappear as virtual events.
  SELECT owner,unixepoch(trigger_at, CASE WHEN substr(trigger_at,12) GLOB '*[Zz+-]*' THEN '+0 seconds' ELSE /*trigger*/'utc' END) AS stamp
  FROM local_times WHERE repeat_instance=1 AND trigger_at IS NOT NULL AND owner IS NOT NULL
), runs AS (
  SELECT owner,min(stamp) AS first,max(stamp) AS last FROM (
    SELECT owner,stamp,stamp-60*row_number() OVER (PARTITION BY owner ORDER BY stamp) AS island FROM triggers
  ) GROUP BY owner,island
), coverage AS MATERIALIZED (
  SELECT owner,group_concat(first||':'||last) AS spans FROM runs GROUP BY owner
), anchors AS (
  SELECT *, CASE WHEN d IS NULL OR substr(s,1,10)=substr(d,1,10) THEN s ELSE d END AS anchor
  FROM local_times
), slots AS (
  SELECT id,updated_at,mode,capacity,detail,
    CASE WHEN card_type='recurrence_rule' THEN NULL
      WHEN mode='month' THEN substr(anchor,1,10)
      WHEN substr(starts,11) IN ('T00:00','T00:00:00','T00:00:00.000')
        AND due_at=substr(starts,1,10)||'T23:59:59.999' THEN substr(anchor,1,10)||'/all-day'
      ELSE substr(anchor,1,10)||'/'||(substr(anchor,12,2)*2+CAST(substr(anchor,15,2) AS INTEGER)/30)
    END AS slot,
    CASE WHEN mode='month' THEN priority ELSE 0 END AS importance,
    substr(anchor,12) AS clock,
    CASE WHEN mode='time' THEN repeat_instance*2 + (s IS NULL OR d IS NULL OR substr(s,1,10)<>substr(d,1,10)) ELSE 0 END AS kind
  FROM anchors CROSS JOIN settings
  WHERE card_type='recurrence_rule' OR substr(anchor,1,10) BETWEEN date(?,'localtime') AND date(?,'localtime')
), ranked AS (
  SELECT id,updated_at,slot,capacity,detail,
    row_number() OVER (PARTITION BY slot ORDER BY importance,clock,kind,id) AS position
  FROM slots WHERE detail='' OR slot=detail
), counts AS (
  -- The total window only needs one row per slot. Include the NULL
  -- recurrence-rule group in both the total and the preview join below.
  SELECT slot, count(*) AS slot_count, sum(count(*)) OVER () AS total_count
  FROM ranked GROUP BY slot
)
SELECT ranked.id,updated_at,total_count,coalesce(ranked.slot,'') AS slot,slot_count,
  coalesce(coverage.spans,'') AS spans
FROM ranked JOIN counts ON counts.slot IS ranked.slot
LEFT JOIN coverage ON ranked.slot IS NULL AND coverage.owner=ranked.id
WHERE (detail<>'' OR ranked.slot IS NULL OR position<=CASE WHEN ranked.slot LIKE '%/all-day' THEN 1 ELSE capacity END)
`
