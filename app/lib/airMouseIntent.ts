/** Session-only intent survives screen remounts; it never owns sensors or sends input. */
export class AirMouseIntentStore {
  private values = new Map<string, boolean>();
  resolve(target: string, defaultOn: boolean): boolean {
    return this.values.get(target) ?? defaultOn;
  }
  set(target: string, on: boolean) { this.values.set(target, on); }
}
export const airMouseIntent = new AirMouseIntentStore();
