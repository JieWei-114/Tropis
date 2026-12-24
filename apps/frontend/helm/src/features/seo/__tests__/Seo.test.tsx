import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Seo } from '../Seo';

const content = (selector: string) =>
  document.head.querySelector(selector)?.getAttribute('content');

describe('Seo', () => {
  afterEach(cleanup);

  it('changes the tags of index.html in place and puts them back', () => {
    // Arrange: what index.html ships
    document.head.innerHTML =
      '<title>Tropis</title><meta name="description" content="default" />';

    // Act
    const page = render(<Seo title="Users" description="People" noindex />);

    // Assert: one of each, or a browser shows the static one
    expect(document.head.querySelectorAll('title')).toHaveLength(1);
    expect(document.title).toBe('Users · Tropis');
    expect(document.head.querySelectorAll('[name=description]')).toHaveLength(
      1,
    );
    expect(content('[name=description]')).toBe('People');
    expect(content('[name=robots]')).toBe('noindex, nofollow');

    // Act: signing out leaves the page
    page.unmount();

    // Assert
    expect(document.title).toBe('Tropis');
    expect(content('[name=description]')).toBe('default');
    expect(content('[name=robots]')).toBeUndefined();
  });

  it('follows from one page to the next', () => {
    // Arrange
    document.head.innerHTML = '<title>Tropis</title>';
    const page = render(<Seo key="a" title="Users" noindex />);

    // Act
    page.rerender(<Seo key="b" title="Stack" noindex />);

    // Assert
    expect(document.title).toBe('Stack · Tropis');
    expect(content('[name=robots]')).toBe('noindex, nofollow');
  });
});
