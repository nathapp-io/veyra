import {
  IsIn,
  IsString,
  Length,
  Matches,
  NotContains,
  ValidateIf,
} from "class-validator";
import type { Format, Style, TopicInput } from "@veyra/contracts";
export class CreateTopicDto implements TopicInput {
  @IsString()
  @Length(1, 160)
  @Matches(/\S/)
  // PostgreSQL TEXT cannot store NUL, so reject it before either store runs.
  @NotContains("\u0000", { message: "title must not contain NUL characters" })
  title!: string;
  @IsIn(["Post", "Video", "Both"]) format!: Format;
  @ValidateIf((input: CreateTopicDto) => input.format !== "Post")
  @IsIn(["Color", "Simple", "Documentary"])
  style?: Style;
}
