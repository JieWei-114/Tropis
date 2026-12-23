import type Pulsar from 'pulsar-client';

/** The probe topic, in the deployment's own namespace (`tenant/namespace`). */
export function healthProbeTopic(namespace: string): string {
  return `persistent://${namespace}/__health_probe__`;
}

/**
 * Pulsar has no ping. One long-lived producer on a probe topic is created on
 * the first check and reused: the check reads its connection state, so a
 * health request never opens a producer of its own. The client reconnects
 * the producer by itself after an outage.
 */
export class PulsarProbe {
  private producer: Promise<Pulsar.Producer> | null = null;

  constructor(
    private readonly client: Pulsar.Client,
    private readonly namespace: string,
  ) {}

  async check(): Promise<void> {
    if (!this.producer) {
      this.producer = this.client
        .createProducer({ topic: healthProbeTopic(this.namespace) })
        .catch((err: unknown) => {
          this.producer = null;
          throw err;
        });
    }
    const producer = await this.producer;
    if (!producer.isConnected()) {
      throw new Error('Pulsar probe producer is disconnected');
    }
  }

  async close(): Promise<void> {
    const pending = this.producer;
    this.producer = null;
    await pending?.then((p) => p.close()).catch(() => undefined);
  }
}
