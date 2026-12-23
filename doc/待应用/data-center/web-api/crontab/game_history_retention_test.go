package crontab

import (
	"app/esindex"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestGameHistoryCutoffKeepsOneDayMarginWithinThirtyDays(t *testing.T) {
	now := time.Date(2026, 4, 30, 12, 1, 0, 0, time.UTC)
	if got := gameHistoryCutoff(now); !got.Equal(time.Date(2026, 4, 1, 12, 1, 0, 0, time.UTC)) {
		t.Fatal(got)
	}
}

func TestGameHistoryTargetsUseCorrectTimestampFields(t *testing.T) {
	cutoff := time.Unix(1800000000, 0)
	want := map[string][]string{
		esindex.Settlement():           {`"playedDate"`, `"to":1800000000000`},
		esindex.FlowingWater():         {`"createTime"`, `"to":1800000000`},
		esindex.FlowingWaterLegacy():   {`"beginTime"`, `"to":1800000000`},
		esindex.PoolRecordLog():        {`"ts"`, `"createTime"`, `"to":1800000000`},
		esindex.GogameRoomRecords():    {`"endedAt"`, `"to":1800000000000`},
		esindex.Name("gogame_replays"): {`"endedAt"`, `"to":1800000000000`},
	}
	for _, target := range gameHistoryExpirationTargets(cutoff) {
		fields, ok := want[target.index]
		if !ok {
			t.Fatal(target.index)
		}
		src, err := target.query.Source()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(src)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range fields {
			if !strings.Contains(string(raw), f) {
				t.Fatalf("%s missing %s: %s", target.index, f, raw)
			}
		}
		delete(want, target.index)
	}
	if len(want) != 0 {
		t.Fatalf("missing cleanup targets: %v", want)
	}
}
