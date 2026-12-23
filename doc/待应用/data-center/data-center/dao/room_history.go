package dao

import (
	"app/esindex"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/olivere/elastic/v7"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var roomInstancePattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)

type RoomHandHistoryRecord struct {
	ID             string                     `json:"id"`
	AgentID        uint32                     `json:"agentId"`
	GameID         string                     `json:"gameId"`
	RoomType       int                        `json:"roomType"`
	PlayMode       int                        `json:"playMode"`
	RoomID         int64                      `json:"roomId"`
	RoomInstanceID string                     `json:"roomInstanceId"`
	InningID       string                     `json:"inningId"`
	Inning         int64                      `json:"inning"`
	CreatedAt      int64                      `json:"createdAt"`
	EndedAt        int64                      `json:"endedAt"`
	Currency       string                     `json:"currency"`
	PrivateRoom    bool                       `json:"privateRoom"`
	Room           map[string]any             `json:"room"`
	Players        json.RawMessage            `json:"players"`
	PublicResult   map[string]any             `json:"publicResult"`
	DetailsByUser  map[string]json.RawMessage `json:"detailsByUser"`
}

type roomHistoryPlayer struct {
	UID uint32 `json:"uid"`
	Bot bool   `json:"isBot"`
}

func roomHistoryIndex() string { return esindex.GogameRoomRecords() }

func validateRoomHandHistoryBatch(records []RoomHandHistoryRecord) error {
	if len(records) < 1 || len(records) > 100 {
		return status.Error(codes.InvalidArgument, "invalid room history batch")
	}
	now := time.Now().UnixMilli()
	for _, record := range records {
		if record.ID == "" || len(record.ID) > 128 || record.AgentID == 0 || strings.TrimSpace(record.GameID) == "" || record.RoomType <= 0 || record.RoomType == 101 || record.RoomID <= 0 || record.RoomID > cashMax || record.Inning <= 0 || record.Inning > cashMax || !roomInstancePattern.MatchString(record.RoomInstanceID) || record.InningID != record.RoomInstanceID+":"+fmt.Sprint(record.Inning) || record.ID != record.InningID || record.CreatedAt <= 0 || record.EndedAt < record.CreatedAt || record.EndedAt < now-30*86400000 || record.EndedAt > now+300000 || !cashCurrency.MatchString(record.Currency) || len(record.Players) == 0 || !json.Valid(record.Players) || len(record.Players) > 6*1024*1024 {
			return status.Error(codes.InvalidArgument, "invalid room history record")
		}
		if _, ok := record.PublicResult["roomInstanceId"]; ok {
			return status.Error(codes.InvalidArgument, "invalid room history result")
		}
		for uid, raw := range record.DetailsByUser {
			if uid == "" || len(uid) > 16 || !json.Valid(raw) || len(raw) > 512*1024 {
				return status.Error(codes.InvalidArgument, "invalid room player detail")
			}
		}
		encoded, err := json.Marshal(record)
		if err != nil || len(encoded) > 8*1024*1024 {
			return status.Error(codes.InvalidArgument, "room history record exceeds size limit")
		}
	}
	return nil
}

func roomHistoryDocumentID(record RoomHandHistoryRecord) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%d:%s", record.AgentID, record.InningID))))
}

func sanitizeRoomPublicValue(value any) any {
	switch current := value.(type) {
	case map[string]any:
		clean := make(map[string]any, len(current))
		for key, item := range current {
			switch key {
			case "players", "firstGameList", "innerPlayerList", "gameEndData", "handPais", "hole", "holeCards", "privateCards":
				continue
			default:
				clean[key] = sanitizeRoomPublicValue(item)
			}
		}
		return clean
	case []any:
		clean := make([]any, len(current))
		for i, item := range current {
			clean[i] = sanitizeRoomPublicValue(item)
		}
		return clean
	default:
		return value
	}
}

func (dd *DBDao) WriteRoomHandHistory(ctx context.Context, es *ESDao, records []RoomHandHistoryRecord) (any, error) {
	if err := validateRoomHandHistoryBatch(records); err != nil {
		return nil, err
	}
	if es == nil || es.es == nil {
		return nil, status.Error(codes.Unavailable, "room history ES unavailable")
	}
	for _, record := range records {
		var players []roomHistoryPlayer
		if err := json.Unmarshal(record.Players, &players); err != nil || len(players) == 0 {
			return nil, status.Error(codes.InvalidArgument, "room history participants required")
		}
		verified := map[uint32]bool{}
		for _, player := range players {
			if player.Bot || player.UID == 0 || verified[player.UID] {
				continue
			}
			if err := dd.centerIdentity(ctx, player.UID, record.AgentID, record.Currency); err != nil {
				return nil, err
			}
			verified[player.UID] = true
		}
	}

	bulk := es.es.Bulk().Retrier(elastic.NewStopRetrier()).Refresh("wait_for")
	for _, record := range records {
		bulk.Add(elastic.NewBulkIndexRequest().Index(roomHistoryIndex()).Id(roomHistoryDocumentID(record)).OpType("create").Doc(record))
	}
	response, err := bulk.Do(ctx)
	if err != nil {
		return nil, err
	}
	if response == nil || len(response.Items) != len(records) {
		return nil, status.Error(codes.Unavailable, "room history response incomplete")
	}
	for i, item := range response.Items {
		if len(item) != 1 {
			return nil, status.Error(codes.Unavailable, "invalid room history bulk item")
		}
		for _, result := range item {
			if result == nil || result.Status < 200 || result.Status >= 300 && result.Status != 409 {
				return nil, status.Error(codes.Unavailable, "room history storage rejected batch")
			}
			if result.Status == 409 {
				stored, getErr := es.es.Get().Index(roomHistoryIndex()).Id(roomHistoryDocumentID(records[i])).Do(ctx)
				if getErr != nil || stored == nil || !stored.Found || stored.Id != roomHistoryDocumentID(records[i]) {
					return nil, status.Error(codes.Unavailable, "room history duplicate confirmation unavailable")
				}
				want, marshalErr := json.Marshal(records[i])
				if marshalErr != nil {
					return nil, marshalErr
				}
				want, marshalErr = canonicalReportJSON(want)
				if marshalErr != nil {
					return nil, marshalErr
				}
				actual, canonErr := canonicalReportJSON(stored.Source)
				if canonErr != nil {
					return nil, canonErr
				}
				if !bytes.Equal(want, actual) {
					return nil, status.Error(codes.FailedPrecondition, "room history conflicts with existing inning")
				}
			}
		}
	}
	return map[string]any{"stored": len(records), "durable": true, "indexed": true}, nil
}

func roomHistoryDetailForViewer(record RoomHandHistoryRecord, viewer uint32) (json.RawMessage, json.RawMessage, error) {
	var players []map[string]any
	if err := json.Unmarshal(record.Players, &players); err != nil {
		return nil, nil, err
	}
	allowed := false
	for _, player := range players {
		uid := uint32(gogameNumber(player["uid"]))
		if uid == viewer {
			allowed = true
			delete(player, "isBot")
			continue
		}
		hand, ok := player["handPais"].([]any)
		if ok {
			shown, shownOK := player["showCards"].([]any)
			if shownOK && len(shown) > 0 {
				player["handPais"] = shown
			} else {
				masked := make([]any, len(hand))
				for i := range masked {
					masked[i] = -1
				}
				player["handPais"] = masked
			}
		}
		if actions, ok := player["operateList"].([]any); ok {
			for _, raw := range actions {
				if action, ok := raw.(map[string]any); ok {
					delete(action, "cards")
					delete(action, "handPais")
				}
			}
		}
		if shown, ok := player["showCards"].([]any); !ok || len(shown) == 0 {
			delete(player, "cards")
			delete(player, "cardTypeInfo")
			delete(player, "cardTypePokers")
		}
		delete(player, "holeCards")
		delete(player, "privateCards")
		delete(player, "hole")
	}
	if !allowed {
		return nil, nil, status.Error(codes.PermissionDenied, "room history player mismatch")
	}
	playersJSON, err := json.Marshal(players)
	if err != nil {
		return nil, nil, err
	}
	var detail map[string]any
	if len(record.PublicResult) > 0 {
		detail = sanitizeRoomPublicValue(record.PublicResult).(map[string]any)
	} else {
		detail = map[string]any{}
	}
	if personal, ok := record.DetailsByUser[fmt.Sprint(viewer)]; ok && json.Valid(personal) {
		var own map[string]any
		if err := json.Unmarshal(personal, &own); err != nil {
			return nil, nil, err
		}
		for key, value := range own {
			detail[key] = sanitizeRoomPublicValue(value)
		}
	}
	if replay, ok := detail["replay"].(map[string]any); ok {
		replay["firstGameList"] = players
	}
	if native, ok := detail["nativeHistory"].(map[string]any); ok {
		if row, ok := native["row"].(map[string]any); ok {
			row["firstGameList"] = players
			if _, exists := row["playerList"]; exists {
				row["playerList"] = players
			}
		}
	}
	detail["firstGameList"] = players
	innerPlayers := make([]map[string]any, 0, len(players))
	for _, player := range players {
		innerPlayers = append(innerPlayers, map[string]any{
			"uid":  player["uid"],
			"name": player["userName"],
			"icon": player["userIcon"],
		})
	}
	detail["innerPlayerList"] = innerPlayers
	detail["gameRoomId"] = record.RoomID
	detail["currInning"] = record.Inning
	detail["roomInstanceId"] = record.RoomInstanceID
	detail["inningId"] = record.InningID
	detailJSON, err := json.Marshal(detail)
	return playersJSON, detailJSON, err
}

func (es *ESDao) attachRoomHistory(ctx context.Context, q UserCenterQuery, rows []UserCenterRecord) ([]UserCenterRecord, error) {
	ids := map[string]bool{}
	for _, row := range rows {
		if roomInstancePattern.MatchString(row.RoomInstanceID) {
			ids[row.RoomInstanceID] = true
		}
	}
	if len(ids) == 0 {
		return rows, nil
	}
	roomIDs := make([]any, 0, len(ids))
	for id := range ids {
		roomIDs = append(roomIDs, id)
	}
	filter := elastic.NewBoolQuery().Filter(
		elastic.NewTermQuery("agentId", q.AgentID),
		elastic.NewMatchPhraseQuery("currency", q.Currency),
		elastic.NewTermsQuery("roomInstanceId.keyword", roomIDs...),
		elastic.NewRangeQuery("endedAt").Gte(q.StartTime).Lte(q.EndTime),
	)
	if q.RoomType > 0 {
		filter.Filter(elastic.NewTermQuery("roomType", q.RoomType))
	}
	if q.Inning > 0 {
		filter.Filter(elastic.NewTermQuery("inning", q.Inning))
	}
	response, err := es.es.Search().Index(roomHistoryIndex()).IgnoreUnavailable(true).Query(filter).TrackTotalHits(false).Size(10000).Sort("endedAt", true).Do(ctx)
	if err != nil {
		return nil, err
	}
	byID := map[string]RoomHandHistoryRecord{}
	if response != nil && response.Hits != nil {
		for _, hit := range response.Hits.Hits {
			var room RoomHandHistoryRecord
			if err := json.Unmarshal(hit.Source, &room); err != nil {
				return nil, err
			}
			if room.AgentID != q.AgentID || room.InningID == "" || !roomInstancePattern.MatchString(room.RoomInstanceID) {
				continue
			}
			byID[room.InningID] = room
		}
	}
	attached := make([]UserCenterRecord, 0, len(rows))
	for _, row := range rows {
		room, ok := byID[row.InningID]
		if !ok || room.RoomInstanceID != row.RoomInstanceID || room.RoomID != row.RoomID || room.Inning != row.Inning || room.RoomType != row.RoomType {
			if q.Kind == "replay" && tableCenterRoom(row.RoomType) {
				continue
			}
			attached = append(attached, row)
			continue
		}
		players, detail, err := roomHistoryDetailForViewer(room, q.UserID)
		if err != nil {
			if status.Code(err) == codes.PermissionDenied {
				continue
			}
			return nil, err
		}
		row.Players = players
		row.Detail = detail
		row.Room = room.Room
		row.PrivateRoom = room.PrivateRoom
		if q.Kind == "replay" {
			var values map[string]json.RawMessage
			if json.Unmarshal(detail, &values) != nil || len(values["replay"]) == 0 {
				continue
			}
		}
		attached = append(attached, row)
	}
	return attached, nil
}
