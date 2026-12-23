package dao

import (
	"context"
	"encoding/json"
	"fmt"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestCashUserCenterWriteIsDisabled(t *testing.T) {
	dd, es, _ := centerFixture(t, func(http.ResponseWriter, *http.Request) { t.Fatal("legacy user-center index must not be written") })
	_, err := dd.WriteUserCenter(context.Background(), es, []UserCenterRecord{{}})
	if status.Code(err) != codes.Unimplemented {
		t.Fatal("cash user-center projection must remain disabled", err)
	}
}

func TestCompetitionReplayRemainsInItsOwnIndex(t *testing.T) {
	dd, es, _ := centerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"_index":"go_gogame_replays"`) {
			t.Error("competition replay used an unexpected index", string(body))
		}
		fmt.Fprint(w, `{"errors":false,"items":[{"create":{"status":201}}]}`)
	})
	record := UserCenterRecord{ID: "mtt-replay", UserID: 42, AgentID: 7, Currency: "CNY", GameID: "holdem", RoomType: 101, RoomID: 81000001, Inning: 1, EndedAt: time.Now().UnixMilli(), EffectiveBet: 0, Net: 0, Players: json.RawMessage(`[]`), Detail: json.RawMessage(`{"replay":{}}`)}
	result, err := dd.WriteHoldemReplays(context.Background(), es, []UserCenterRecord{record})
	if err != nil {
		t.Fatal(err)
	}
	if result.(map[string]any)["indexed"] != true {
		t.Fatal(result)
	}
}
