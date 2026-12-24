import { S3ObjectsAdapter } from '../../src/infrastructure/objects/adapters/s3/s3-objects.adapter';
import { describeObjectsPort } from '../../src/infrastructure/objects/__tests__/objects.conformance';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

describeWithDocker('Objects conformance (seaweedfs)')(
  'Objects conformance (seaweedfs)',
  () => {
    let container: StartedContainer;
    let objects: S3ObjectsAdapter;

    beforeAll(async () => {
      container = startContainer({
        image: 'chrislusf/seaweedfs:4.59',
        label: 'seaweedfs',
        ports: [8333],
        env: {
          AWS_ACCESS_KEY_ID: 'conformance',
          AWS_SECRET_ACCESS_KEY: 'conformance-secret',
        },
        command: ['mini', '-dir=/data'],
      });
      objects = new S3ObjectsAdapter({
        endPoint: container.host,
        port: container.port(8333),
        useSSL: false,
        accessKey: 'conformance',
        secretKey: 'conformance-secret',
        region: 'us-east-1',
        bucket: 'conformance',
      });
      await readyOrStop(container, () =>
        waitUntil(
          'seaweedfs',
          async () => (await objects.health()).status === 'up',
          120_000,
          container,
        ),
      );
    });

    afterAll(async () => {
      await container?.stop();
    });

    describeObjectsPort('seaweedfs', { make: () => objects });
  },
);
