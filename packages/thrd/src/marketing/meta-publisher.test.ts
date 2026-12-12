import { describe, expect, it, vi } from 'vitest';
import { MetaThreadsPublisher } from './meta-publisher.js';

const credentials = { userId: '765', accessToken: 'fake-token' };

describe('Meta Threads publisher', () => {
  it('checks quota and separates container creation and publication from permalink lookup', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ data: [{ quota_usage: 3, config: { quota_total: 100 } }] })
      )
      .mockResolvedValueOnce(Response.json({ id: '888' }))
      .mockResolvedValueOnce(Response.json({ status: 'FINISHED' }))
      .mockResolvedValueOnce(Response.json({ id: '999' }))
      .mockResolvedValueOnce(
        Response.json({
          id: '999',
          permalink: 'https://www.threads.com/@example/post/example',
          timestamp: '2027-01-12T13:00:00+0000',
        })
      );
    const publisher = new MetaThreadsPublisher(fetcher);
    expect(await publisher.hasQuota(credentials)).toBe(true);
    expect(
      await publisher.createContainer(credentials, {
        objective: 'Giới thiệu',
        text: 'Chào bạn!',
        callToAction: 'Trò chuyện với An',
        linkUrl: 'https://betterwithan.com/?utm_campaign=launch',
      })
    ).toBe('888');
    expect(await publisher.getContainerStatus(credentials, '888')).toBe('FINISHED');
    expect(await publisher.publish(credentials, '888')).toBe('999');
    expect(await publisher.getPublication(credentials, '999')).toEqual({
      threadsPostId: '999',
      permalink: 'https://www.threads.com/@example/post/example',
      publishedAt: '2027-01-12T13:00:00.000Z',
    });

    const [quota, create, status, publish, metadata] = fetcher.mock.calls;
    expect(String(quota[0])).toBe(
      'https://graph.threads.net/v1.0/765/threads_publishing_limit?fields=quota_usage%2Cconfig'
    );
    expect(String(create[0])).toBe('https://graph.threads.net/v1.0/765/threads');
    expect(create[1]).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer fake-token' },
    });
    expect(Object.fromEntries(create[1]?.body as URLSearchParams)).toEqual({
      media_type: 'TEXT',
      auto_publish_text: 'false',
      text: 'Chào bạn!\n\nTrò chuyện với An\n\nhttps://betterwithan.com/?utm_campaign=launch',
    });
    expect(String(status[0])).toBe('https://graph.threads.net/v1.0/888?fields=status');
    expect(String(publish[0])).toBe('https://graph.threads.net/v1.0/765/threads_publish');
    expect(Object.fromEntries(publish[1]?.body as URLSearchParams)).toEqual({ creation_id: '888' });
    expect(String(metadata[0])).toBe(
      'https://graph.threads.net/v1.0/999?fields=id%2Cpermalink%2Ctimestamp'
    );
  });

  it('looks up a permalink only in the selected account and sends reply containers explicitly', async () => {
    const post = {
      id: '999',
      permalink: 'https://www.threads.com/@example/post/Aa123',
      timestamp: '2027-01-12T13:00:00+0000',
      username: 'example',
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          data: [],
          paging: { next: 'https://invalid.example/ignored', cursors: { after: 'cursor' } },
        })
      )
      .mockResolvedValueOnce(Response.json({ data: [post] }))
      .mockResolvedValueOnce(Response.json(post))
      .mockResolvedValueOnce(Response.json({ ...post, username: 'other' }))
      .mockResolvedValueOnce(Response.json({ id: '123' }));
    const publisher = new MetaThreadsPublisher(fetcher);
    expect(
      await publisher.getOwnedPublication(
        credentials,
        'https://www.threads.net/@example/post/Aa123?x=1',
        'example'
      )
    ).toMatchObject({ threadsPostId: '999' });
    expect(String(fetcher.mock.calls[1][0])).toBe(
      'https://graph.threads.net/v1.0/765/threads?fields=id%2Cpermalink%2Ctimestamp&limit=100&after=cursor'
    );
    expect(await publisher.getOwnedPublication(credentials, '999', 'example')).toMatchObject({
      threadsPostId: '999',
    });
    expect(await publisher.getOwnedPublication(credentials, '999', 'example')).toBeNull();
    expect(
      await publisher.getOwnedPublication(
        credentials,
        'https://example.org/@example/post/Aa123',
        'example'
      )
    ).toBeNull();
    expect(await publisher.createReplyContainer(credentials, '999', 'Thanks')).toBe('123');
    expect(Object.fromEntries(fetcher.mock.calls[4][1]?.body as URLSearchParams)).toEqual({
      media_type: 'TEXT',
      reply_to_id: '999',
      text: 'Thanks',
      auto_publish_text: 'false',
    });
  });

  it('only classifies explicit Meta client rejections as safe to retry', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 190 } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 4 } }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 4 } }, { status: 500 }));
    const publisher = new MetaThreadsPublisher(fetcher);
    await expect(publisher.publish(credentials, '999')).rejects.toMatchObject({
      reason: 'reconnect',
    });
    await expect(publisher.publish(credentials, '999')).rejects.toMatchObject({ reason: 'quota' });
    await expect(publisher.publish(credentials, '999')).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('does not infer the post ID from a published container or guess whether a finished container published', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: '888', status: 'PUBLISHED' }))
      .mockResolvedValueOnce(Response.json({ id: '888', status: 'FINISHED' }))
      .mockResolvedValueOnce(Response.json({ id: '888', status: 'EXPIRED' }));
    const publisher = new MetaThreadsPublisher(fetcher);
    expect(await publisher.reconcile(credentials, '888')).toEqual({
      status: 'published_unidentified',
    });
    expect(await publisher.reconcile(credentials, '888')).toEqual({ status: 'unknown' });
    expect(await publisher.reconcile(credentials, '888')).toEqual({
      status: 'terminal_unpublished',
    });
  });
});
