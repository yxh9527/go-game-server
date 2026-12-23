package dao

import (
	"app/entity"
	"encoding/json"
	"testing"
)

func displayReportFixture() *entity.CacheRecordsReq {
	report := map[string]any{"id": "instance:1:42", "userId": 42, "agentId": 7, "currency": "CNY", "roomType": 19, "roomId": 700000, "roomInstanceId": "42e215ef-0b78-4a36-9cdf-0f23b1427c86", "inningId": "42e215ef-0b78-4a36-9cdf-0f23b1427c86:1", "inning": 1, "endedAt": 123456789, "effectiveBet": 100, "net": 100, "balance": -1, "detail": map[string]any{"ownCards": []any{1, 2}}}
	payload, _ := json.Marshal(map[string]any{"score": 100, "completedDisplayReport": report})
	return &entity.CacheRecordsReq{AgentId: 7, UserId: 42, Currency: "CNY", Bet: 1, Win: 2, Balance: 12.34, Log: string(payload)}
}
func TestSettledDisplayProjectionUsesOriginalIdentityAndAuthoritativeMoney(t *testing.T) {
	record := displayReportFixture()
	report, err := settledDisplayDocuments(record)
	if err != nil {
		t.Fatal(err)
	}
	if report["balance"] != int64(1234) || report["roomInstanceId"] != "42e215ef-0b78-4a36-9cdf-0f23b1427c86" || report["inningId"] != "42e215ef-0b78-4a36-9cdf-0f23b1427c86:1" {
		t.Fatal(report)
	}
	for _, field := range []string{"players", "room", "firstGameList", "gameEndData"} {
		if _, exists := report[field]; exists {
			t.Fatalf("personal settlement contains room data %s", field)
		}
	}
	for _, field := range []string{"agentId", "userId", "currency", "net", "effectiveBet"} {
		var envelope map[string]any
		_ = json.Unmarshal([]byte(record.Log), &envelope)
		row := envelope["completedDisplayReport"].(map[string]any)
		if field == "currency" {
			row[field] = "USD"
		} else {
			row[field] = 999
		}
		raw, _ := json.Marshal(envelope)
		changed := *record
		changed.Log = string(raw)
		if _, err = settledDisplayDocuments(&changed); err == nil {
			t.Fatal("inconsistent display report accepted", field)
		}
	}
	legacy := *record
	legacy.Log = `{"score":100}`
	if report, err = settledDisplayDocuments(&legacy); err != nil || report != nil {
		t.Fatal("invented report for legacy result", report, err)
	}
}
