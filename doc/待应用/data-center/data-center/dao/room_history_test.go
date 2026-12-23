package dao

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func roomHistoryFixture() RoomHandHistoryRecord {
	now := time.Now().UnixMilli()
	instance := "42e215ef-0b78-4a36-9cdf-0f23b1427c86"
	return RoomHandHistoryRecord{
		ID:             instance + ":7",
		AgentID:        7,
		GameID:         "holdem",
		RoomType:       19,
		RoomID:         700000,
		RoomInstanceID: instance,
		InningID:       instance + ":7",
		Inning:         7,
		CreatedAt:      now - 1000,
		EndedAt:        now,
		Currency:       "CNY",
		Room:           map[string]any{"smallBlind": 10},
		Players:        json.RawMessage(`[{"uid":42,"handPais":[1,2],"showCards":[1,2]},{"uid":90000001,"isBot":true,"handPais":[7,8],"showCards":[]}]`),
		PublicResult:   map[string]any{"commonCards": []any{3, 4, 5}},
		DetailsByUser: map[string]json.RawMessage{
			"42": json.RawMessage(`{"replay":{"roundEvents":[]}}`),
		},
	}
}

func TestRoomHistoryWritesOneValidatedDocumentAndConfirmsIndex(t *testing.T) {
	calls := 0
	dd, es, _ := centerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"_index":"go_gogame_room_records"`) || !strings.Contains(string(body), `"create"`) || !strings.Contains(string(body), `"roomInstanceId"`) {
			t.Error("room history write missing deterministic source", string(body))
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"errors":false,"items":[{"create":{"status":201}}]}`)
	})
	record := roomHistoryFixture()
	value, err := dd.WriteRoomHandHistory(context.Background(), es, []RoomHandHistoryRecord{record})
	if err != nil {
		t.Fatal(err)
	}
	if value.(map[string]any)["indexed"] != true || calls != 1 {
		t.Fatal(value, calls)
	}
	record.EndedAt = 0
	if _, err = dd.WriteRoomHandHistory(context.Background(), es, []RoomHandHistoryRecord{record}); status.Code(err) != codes.InvalidArgument {
		t.Fatal("missing history timestamp was accepted", err)
	}
}

func TestRoomHistoryViewerGetsOwnCardsAndMaskedOpponentCards(t *testing.T) {
	players, detail, err := roomHistoryDetailForViewer(roomHistoryFixture(), 42)
	if err != nil {
		t.Fatal(err)
	}
	var rows []map[string]any
	if err = json.Unmarshal(players, &rows); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(rows[0]["handPais"]) != "[1 2]" || fmt.Sprint(rows[1]["handPais"]) != "[-1 -1]" {
		t.Fatal(rows)
	}
	var view map[string]any
	if err = json.Unmarshal(detail, &view); err != nil {
		t.Fatal(err)
	}
	if view["roomInstanceId"] != roomHistoryFixture().RoomInstanceID || view["replay"].(map[string]any)["firstGameList"] == nil {
		t.Fatal(view)
	}
	if _, _, err = roomHistoryDetailForViewer(roomHistoryFixture(), 43); status.Code(err) != codes.PermissionDenied {
		t.Fatal("nonparticipant was authorized", err)
	}
}
