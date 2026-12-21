export type Format = "Post" | "Video" | "Both";
export type Style = "Color" | "Simple" | "Documentary";
export interface TopicInput {
  title: string;
  format: Format;
  style?: Style;
}
export interface Topic extends TopicInput {
  id: string;
}
export interface Result<T> {
  ret: number;
  data: T;
}
