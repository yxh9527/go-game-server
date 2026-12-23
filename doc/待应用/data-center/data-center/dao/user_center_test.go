package dao

import (
	"context"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"github.com/olivere/elastic/v7"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func centerFixture(t *testing.T, work func(http.ResponseWriter, *http.Request)) (*DBDao, *ESDao, UserCenterQuery) {
	t.Helper()
	client, _, a := cashFixture(t)
	before := redisDao
	redisDao = &RedisDao{Client: client}
	t.Cleanup(func() { redisDao = before })
	server := httptest.NewServer(http.HandlerFunc(work))
	t.Cleanup(server.Close)
	es, err := elastic.NewClient(elastic.SetURL(server.URL), elastic.SetSniff(false), elastic.SetHealthcheck(false))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(es.Stop)
	now := time.Now().UnixMilli()
	return &DBDao{}, NewESDao(es), UserCenterQuery{UserID: a.UserID, AgentID: a.AgentID, Currency: a.Currency, Kind: "battles", RoomType: 19, StartTime: now - 86400000, EndTime: now, Page: 1, Size: 10, SortDesc: true}
}
func TestUserCenterQueryIsScopedAndGroupsActualRooms(t *testing.T) {
	calls := 0
	now := time.Now().UnixMilli()
	dd, es, q := centerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		body, _ := io.ReadAll(r.Body)
		text := string(body)
		for _, needle := range []string{`"userId":42`, `"agentId":7`, `"currency":{"query":"CNY"}`, `"complete":true`} {
			if !strings.Contains(text, needle) {
				t.Errorf("missing scope %s in %s", needle, text)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		if !strings.Contains(r.URL.Path, "go_gp_settlement") {
			t.Error("wrong cash history index", r.URL.Path)
		}
		json.NewEncoder(w).Encode(map[string]any{"hits": map[string]any{"hits": []any{financialHistoryHit(1, now-1000, 10, 100), financialHistoryHit(2, now, 20, 200)}}})
	})
	result, err := dd.UserCenter(context.Background(), es, q)
	if err != nil {
		t.Fatal(err)
	}
	out := result.(map[string]any)
	if out["total"].(int64) != 1 || out["totalScore"].(float64) != 30 {
		t.Fatal(out)
	}
	rows := out["records"].([]UserCenterRecord)
	if len(rows) != 1 || rows[0].Aggregate["totalHands"].(int64) != 2 {
		t.Fatal(rows)
	}
	q.AgentID = 8
	if _, err = dd.UserCenter(context.Background(), es, q); status.Code(err) != codes.PermissionDenied {
		t.Fatal("agent mismatch not rejected", err)
	}
	if calls != 1 {
		t.Fatal("mismatched scope queried ES")
	}
}
func TestUserCenterStorageErrorsAreNotEmptySuccess(t *testing.T) {
	dd, es, q := centerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(500)
		fmt.Fprint(w, `{"error":{"type":"unavailable","reason":"offline"},"status":500}`)
	})
	if _, err := dd.UserCenter(context.Background(), es, q); err == nil {
		t.Fatal("ES outage masked as empty list")
	}
	q.Page = 0
	if _, err := dd.UserCenter(context.Background(), es, q); status.Code(err) != codes.InvalidArgument {
		t.Fatal(err)
	}
}
func TestUserCenterFundsMergeExistingSourcesWithCorrectUnits(t *testing.T) {
	now := time.Now().UnixMilli()
	dd, es, q := centerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "go_gp_settlement") {
			json.NewEncoder(w).Encode(map[string]any{"hits": map[string]any{"hits": []any{financialHistoryHit(1, now-3000, 50, 100)}}})
			return
		}
		fmt.Fprintf(w, `{"hits":{"total":{"value":1},"hits":[{"_id":"old-bill","_source":{"agentId":7,"userId":42,"gameId":99,"currency":"CNY","createTime":%d,"desc":"rebate","bet":0,"award":1.5,"currentScore":12.34}}]}}`, (now-2000)/1000)
	})
	database, script := gogameTestDB(t, gogameSQLStep{contains: "gp_user_score_log", columns: []string{"count"}, values: [][]driver.Value{{int64(1)}}},
		gogameSQLStep{contains: "gp_user_score_log", columns: []string{"id", "log_on", "log_type", "score", "user_score", "created"}, values: [][]driver.Value{{int64(1), "score-log", int64(1), "2.50", "14.84", now / 1000}}})
	dd.manager = database
	q.Kind = "funds"
	q.RoomType = 0
	q.Size = 2
	value, err := dd.UserCenter(context.Background(), es, q)
	if err != nil {
		t.Fatal(err)
	}
	out := value.(map[string]any)
	logs := out["logs"].([]map[string]any)
	if out["total"].(int64) != 3 || len(logs) != 2 || logs[0]["point"].(int64) != 250 || logs[0]["lastPoint"].(int64) != 1484 || logs[1]["point"].(int64) != 150 || logs[1]["lastPoint"].(int64) != 1234 {
		t.Fatal(out)
	}
	if len(script.steps) != 0 {
		t.Fatal("transfer source was not queried")
	}
}

func TestUserCenterTournamentUsesRealRegistrationsAndPaidRewards(t *testing.T) {
	dd, es, q := centerFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error("tournament history must not query ES") })
	now := time.Now().UnixMilli()
	payload := `{"registrations":{"42":{"userId":42,"name":"me","rank":1,"status":"winner","receipt":{"paidGold":100,"paidService":10}},"43":{"userId":43,"name":"other","rank":2,"status":"eliminated"}},"prizes":[{"status":"paid","plan":{"userId":42,"kind":"money","amount":500,"currency":"CNY"},"receipt":{"amount":500,"currency":"CNY"}},{"status":"pending","plan":{"userId":42,"kind":"money","amount":999,"currency":"CNY"}}]}`
	database, _ := gogameTestDB(t, gogameSQLStep{contains: "gg_match_runtime", columns: []string{"id", "agent_id", "currency", "start_time", "end_time", "state", "championship_name", "payload", "current_player"},
		values: [][]driver.Value{{int64(9), int64(7), "CNY", now - 10000, now, int64(3), "event", payload, int64(2)}}})
	dd.manager = database
	q.Kind = "matches"
	q.RoomType = 101
	value, err := dd.UserCenter(context.Background(), es, q)
	if err != nil {
		t.Fatal(err)
	}
	out := value.(map[string]any)
	matches := out["matches"].([]map[string]any)
	if len(matches) != 1 || out["totalScore"].(int64) != 390 || matches[0]["rewardAmount"].(int64) != 500 || len(matches[0]["MTTUserRanks"].([]map[string]any)) != 2 {
		t.Fatal(out)
	}
}

func TestUserCenterTicketHistoryReadsExistingHoldingTimestamps(t *testing.T) {
	dd, es, q := centerFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error("ticket history must not query ES") })
	now := time.Now().Unix()
	const serverID = "11111111-1111-1111-1111-111111111111"
	metadata := func(schema string) gogameSQLStep {
		return gogameSQLStep{contains: "SELECT @@server_uuid", columns: []string{"server_id", "db_name"}, values: [][]driver.Value{{serverID, schema}}}
	}
	join := "FROM `go_player`.`gg_ticket_hold` h JOIN gg_ticket t ON t.id=h.ticket_id"
	managerDB, managerScript := gogameTestDB(t, metadata("go_manager"),
		gogameSQLStep{contains: join, columns: []string{"count"}, values: [][]driver.Value{{int64(2)}}},
		gogameSQLStep{contains: join, columns: []string{"id", "created", "num", "source_id"}, values: [][]driver.Value{{"used:1", now, int64(-1), int64(1)}, {"issued:1", now - 100, int64(1), int64(0)}}})
	playerDB, playerScript := gogameTestDB(t, metadata("go_player"))
	dd.manager, dd.db = managerDB, playerDB
	q.Kind = "tickets"
	q.RoomType = 0
	value, err := dd.UserCenter(context.Background(), es, q)
	if err != nil {
		t.Fatal(err)
	}
	out := value.(map[string]any)
	logs := out["logs"].([]map[string]any)
	if out["total"].(int64) != 2 || len(logs) != 2 || logs[0]["num"].(int) != -1 || logs[1]["num"].(int) != 1 {
		t.Fatal(out)
	}
	if _, invented := logs[0]["lastNum"]; invented {
		t.Fatal("unknown historical ticket balance was invented")
	}
	if len(managerScript.steps) != 0 || len(playerScript.steps) != 0 {
		t.Fatal("ticket history did not read both database identities and query the manager DB")
	}
}
