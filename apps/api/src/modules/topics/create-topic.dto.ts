import { IsIn, IsString, Length, Matches, ValidateIf } from "class-validator";
import type { Format, Style, TopicInput } from "@veyra/api-client";
export class CreateTopicDto implements TopicInput {
  @IsString() @Length(1, 160) @Matches(/\S/) title!: string;
  @IsIn(["Post", "Video", "Both"]) format!: Format;
  @ValidateIf((input: CreateTopicDto) => input.format !== "Post")
  @IsIn(["Color", "Simple", "Documentary"])
  style?: Style;
}
