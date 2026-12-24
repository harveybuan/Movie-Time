/**
 * Every query index the app relies on, by collection. The daily database job creates any that are missing.
 *
 * `libraryIndexes` match the account library queries exactly: equality fields first, then the sort field in its query
 * direction, so Couchbase reads the first rows of the index instead of fetching and sorting a user's whole history.
 */
const libraryIndexes = (collection) => [
  [`idx_${collection}_library_watched`, ['type', 'userId', 'experience', 'watchedAt DESC']],
  [`idx_${collection}_library_updated`, ['type', 'userId', 'experience', 'updatedAt DESC']],
  // Holds every field the watched-episode query returns, so it never fetches a document.
  [`idx_${collection}_watched_episodes`, ['type', 'userId', 'experience', 'completed', 'mediaProvider', 'mediaType', 'mediaId', 'season', 'episode']],
];

export const INDEXES = {
  announcements: [['idx_announcements_publication', ['type', 'state', 'publishAt', 'expiresAt']], ['idx_announcements_created', ['type', 'createdAt']]],
  feedback: [['idx_feedback_created', ['type', 'createdAt']]],
  identity: [
    ['idx_identity_user_email', ['type', 'email']],
    ['idx_identity_account_provider', ['type', 'provider', 'providerAccountId']],
  ],
  papiflix: [
    ...libraryIndexes('papiflix'),
    ['idx_papiflix_user_updated', ['type', 'userId', 'updatedAt']],
    ['idx_papiflix_user_watched', ['type', 'userId', 'watchedAt']],
    ['idx_papiflix_record_user_media', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType']],
    ['idx_papiflix_progress_episode', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType', 'season', 'episode']],
    ['idx_papiflix_comment_media', ['type', 'mediaId', 'mediaType', 'mediaProvider', 'createdAt']],
    ['idx_papiflix_experience_updated', ['type', 'experience', 'updatedAt']],
  ],
  papianime: [
    ...libraryIndexes('papianime'),
    ['idx_papianime_user_updated', ['type', 'userId', 'updatedAt']],
    ['idx_papianime_user_watched', ['type', 'userId', 'watchedAt']],
    ['idx_papianime_record_user_media', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType']],
    ['idx_papianime_progress_episode', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType', 'season', 'episode']],
    ['idx_papianime_anime_list', ['type', 'userId', 'anilistId', 'updatedAt']],
    ['idx_papianime_comment_media', ['type', 'mediaId', 'mediaType', 'mediaProvider', 'createdAt']],
    ['idx_papianime_experience_updated', ['type', 'experience', 'updatedAt']],
  ],
  mangadex: [
    ...libraryIndexes('mangadex'),
    ['idx_mangadex_user_updated', ['type', 'userId', 'updatedAt']],
    ['idx_mangadex_user_watched', ['type', 'userId', 'watchedAt']],
    ['idx_mangadex_record_user_media', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType']],
    ['idx_mangadex_progress_episode', ['type', 'userId', 'mediaId', 'mediaProvider', 'mediaType', 'season', 'episode']],
    ['idx_mangadex_comment_media', ['type', 'mediaId', 'mediaType', 'mediaProvider', 'createdAt']],
  ],
  analytics: [
    ['idx_analytics_session_seen', ['type', 'lastSeenAt', 'isAdmin', 'country', 'experience']],
    ['idx_analytics_session_user', ['type', 'userId', 'lastSeenAt']],
  ],
};

const quote = (name) => `\`${name.replaceAll('`', '``')}\``;
const quoteField = (field) => field.replace(/^(\w+)( DESC)?$/, (_, name, direction = '') => quote(name) + direction);

/**
 * Creates missing indexes and starts building any that are not built yet. Safe to run repeatedly: existing indexes are
 * left alone, builds run in the background on the cluster, and one failure does not stop the rest.
 */
export async function ensureIndexes(cluster, bucketName, scopeName, collections = Object.keys(INDEXES)) {
  const { rows } = await cluster.query(
    'SELECT keyspace_id AS collection, name, state FROM system:indexes WHERE bucket_id = $bucket AND scope_id = $scope',
    { parameters: { bucket: bucketName, scope: scopeName } },
  );
  const states = new Map(rows.map((row) => [`${row.collection}.${row.name}`, row.state]));
  const report = { building: [], created: [], failed: [], online: 0 };

  for (const collection of collections) {
    const indexes = INDEXES[collection];
    const keyspace = [bucketName, scopeName, collection].map(quote).join('.');
    const unbuilt = [];
    for (const [name, fields] of indexes) {
      const state = states.get(`${collection}.${name}`);
      if (state === 'online') report.online += 1;
      else if (state === 'deferred') unbuilt.push(name);
      else if (state) report.building.push(name);
      else {
        try {
          await cluster.query(`CREATE INDEX ${quote(name)} IF NOT EXISTS ON ${keyspace}(${fields.map(quoteField).join(', ')}) WITH {"defer_build": true}`);
          report.created.push(name);
          unbuilt.push(name);
        } catch (error) {
          report.failed.push(`${name}: ${error?.name ?? 'Error'}`);
        }
      }
    }
    if (!unbuilt.length) continue;
    try {
      await cluster.query(`BUILD INDEX ON ${keyspace}(${unbuilt.map(quote).join(', ')})`);
      report.building.push(...unbuilt);
    } catch (error) {
      // Couchbase refuses a new build while another is running; the indexes stay deferred until the next run.
      report.failed.push(`build ${collection}: ${error?.name ?? 'Error'}`);
    }
  }
  return report;
}
