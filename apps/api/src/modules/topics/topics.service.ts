import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { randomUUID } from "node:crypto";
import type { Topic, TopicInput } from "@veyra/api-client";

@Injectable()
export class TopicsService {
  private readonly topics: Topic[] = [];
  constructor(private readonly events: EventEmitter2) {}
  list() {
    return this.topics.slice();
  }
  create({ title, format, style }: TopicInput) {
    const topic: Topic = {
      id: randomUUID(),
      title: title.trim(),
      format,
      ...(format === "Post" ? {} : { style }),
    };
    this.topics.unshift(topic);
    this.events.emit("topic.created", { id: topic.id });
    return topic;
  }
}
