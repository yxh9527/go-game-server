export type MessageFamily = "SEND" | "PUSH" | "CHAT_SEND" | "CHAT_PUSH" | "ROOM_SEND" | "ROOM_PUSH";
export interface SchemaAnalysis {
  schema: string;
  evidence: string[];
}
export interface MessageEntry extends SchemaAnalysis {
  name: string;
  id: number;
  hex: string;
}
export interface MessageGroup {
  name: MessageFamily;
  title: string;
  direction: "客户端 -> 服务端" | "服务端 -> 客户端";
  entries: MessageEntry[];
}
/** Examples describe the extractor's placeholders, not validated wire payloads. */
export type JsonExample = "" | 0 | false | null | unknown[] | Record<string, unknown>;
