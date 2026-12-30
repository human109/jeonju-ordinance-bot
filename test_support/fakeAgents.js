// Cloudflare `agents` 패키지의 테스트 대역: this.sql을 메모리 SQLite로 제공한다.
import { DatabaseSync } from 'node:sqlite';

export class Agent {
  #db = new DatabaseSync(':memory:');

  constructor(ctx, env) {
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
