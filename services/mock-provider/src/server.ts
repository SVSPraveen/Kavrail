import { buildMockProviderApp } from './app.js';

const PORT = Number(process.env.PORT) || 8090;
const HOST = '0.0.0.0';

async function main(): Promise<void> {
  const app = buildMockProviderApp();
  const address = await app.listen({ port: PORT, host: HOST });
  // eslint-disable-next-line no-console
  console.log(`mock-provider listening on ${address}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});