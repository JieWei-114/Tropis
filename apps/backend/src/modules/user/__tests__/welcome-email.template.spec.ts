import type { TenantId } from '../../../common/keyspace';
import { NotificationTemplates } from '../../notification/services/notification-templates';
import type { UserRepository } from '../repositories/user.repository';
import { WelcomeEmailTemplate } from '../services/welcome-email.template';

describe('WelcomeEmailTemplate', () => {
  const tenant = 'acme' as TenantId;
  const users = { findById: jest.fn() };
  const templates = new NotificationTemplates();
  const template = new WelcomeEmailTemplate(
    templates,
    users as unknown as UserRepository,
  );
  template.onModuleInit();

  beforeEach(() => users.findById.mockReset());

  it('reads the address when it is sent and HTML-escapes the name', async () => {
    // Arrange
    users.findById.mockResolvedValue({
      name: '<img src=x onerror=alert(1)>&"\'',
      email: 'ada@example.com',
    });

    // Act
    const email = await templates.email('welcome')!(tenant, 'user-1');

    // Assert
    expect(users.findById).toHaveBeenCalledWith(tenant, 'user-1');
    expect(email?.to).toBe('ada@example.com');
    expect(email?.html).not.toContain('<img');
    expect(email?.html).toContain(
      '&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;',
    );
  });

  it('sends nothing to an account deleted before the send', async () => {
    users.findById.mockResolvedValue(null);
    await expect(template.render(tenant, 'user-1')).resolves.toBeNull();
  });
});
