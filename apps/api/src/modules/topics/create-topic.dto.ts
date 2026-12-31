import { IsIn, IsOptional, IsString, IsUUID, Length, Matches, ValidateIf } from "class-validator";
import type { Format, Style, TopicInput } from "@veyra/contracts";
export class CreateTopicDto implements TopicInput {
  @IsString() @Length(1, 160) @Matches(/\S/) title!: string;
  @IsIn(["Post", "Video", "Both"]) format!: Format;
  @ValidateIf((input: CreateTopicDto) => input.format !== "Post")
  @IsIn(["Color", "Simple", "Documentary"])
  style?: Style;
  @IsOptional() @IsUUID() brandId?: string;
}
