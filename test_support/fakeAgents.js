// Cloudflare `agents` 패키지의 테스트 대역: this.sql을 메모리 SQLite로 제공한다.
import { DatabaseSync } from 'node:sqlite';

export class Agent {
  #db;

  /** ctx.testDb를 함께 쓰는 인스턴스끼리는 저장소가 같다 (메모리에서 내려갔다가 다시 뜬 Durable Object). */
  constructor(ctx, env) {
    this.#db = ctx.testDb ?? new DatabaseSync(':memory:');
    this.ctx = ctx;
    this.env = env;
  }

  sql(strings, ...values) {
    return this.#db.prepare(strings.join('?')).all(...values);
  }
}

export async function getAgentByName(namespace, name) {
  return namespace.agents?.[name] ?? namespace.agent;
}
