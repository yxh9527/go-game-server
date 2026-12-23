package dao

import (
	"app/entity"
	"bytes"
	"encoding/json"
	"fmt"
	"github.com/shopspring/decimal"
)

// The display document is captured by the game before settlement commit and
// travels in the existing immutable result. No missing cards/results are made up.
func settledDisplayDocuments(record *entity.CacheRecordsReq) (map[string]any, error) {
	if record == nil {
		return nil, fmt.Errorf("nil final financial report")
	}
	var envelope struct {
		Report json.RawMessage `json:"completedDisplayReport"`
	}
	if json.Unmarshal([]byte(record.Log), &envelope) != nil || len(envelope.Report) == 0 {
		return nil, nil
	}
	if len(envelope.Report) > 256000 {
		return nil, fmt.Errorf("final display report exceeds size limit")
	}
	var report map[string]any
	decoder := json.NewDecoder(bytes.NewReader(envelope.Report))
	decoder.UseNumber()
	if decoder.Decode(&report) != nil {
		return nil, fmt.Errorf("invalid final display report")
	}
	number := func(key string) (int64, bool) {
		raw, ok := report[key].(json.Number)
		if !ok {
			return 0, false
		}
		n, err := raw.Int64()
		return n, err == nil
	}
	agent, ok := number("agentId")
	if !ok || agent != int64(record.AgentId) {
		return nil, fmt.Errorf("final display agent mismatch")
	}
	uid, ok := number("userId")
	if !ok || uid != int64(record.UserId) {
		return nil, fmt.Errorf("final display player mismatch")
	}
	if report["currency"] != record.Currency {
		return nil, fmt.Errorf("final display currency mismatch")
	}
	id, ok := report["id"].(string)
	if !ok || id == "" || len(id) > 128 {
		return nil, fmt.Errorf("invalid final display identity")
	}
	for _, field := range []string{"roomId", "inning", "endedAt"} {
		n, ok := number(field)
		if !ok || n <= 0 || n > 9007199254740991 {
			return nil, fmt.Errorf("invalid final display %s", field)
		}
	}
	net, ok := number("net")
	actual := decimal.NewFromFloat(record.Win).Sub(decimal.NewFromFloat(record.Bet)).Shift(2)
	if !ok || !actual.IsInteger() || !actual.Equal(decimal.NewFromInt(net)) {
		return nil, fmt.Errorf("final display net does not match settled money")
	}
	bet, ok := number("effectiveBet")
	if !ok || bet < 0 || !decimal.NewFromFloat(record.Bet).Shift(2).Equal(decimal.NewFromInt(bet)) {
		return nil, fmt.Errorf("final display bet does not match settled money")
	}
	roomType, ok := number("roomType")
	if !ok || roomType <= 0 || roomType == 101 {
		return nil, fmt.Errorf("invalid financial display room type")
	}
	if _, ok = report["detail"].(map[string]any); !ok {
		return nil, fmt.Errorf("final display details missing")
	}
	balance := decimal.NewFromFloat(record.Balance).Shift(2)
	if !balance.IsInteger() || balance.IsNegative() {
		return nil, fmt.Errorf("invalid settled display balance")
	}
	report["balance"] = balance.IntPart()
	delete(report, "replayOnly")
	delete(report, "aggregate")
	return report, nil
}
