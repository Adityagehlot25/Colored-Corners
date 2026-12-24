import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const landingPageSrc = fs.readFileSync(
  path.resolve(__dirname, '../src/pages/LandingPage.jsx'),
  'utf8'
);
const navbarSrc = fs.readFileSync(
  path.resolve(__dirname, '../src/components/Navbar.jsx'),
  'utf8'
);

describe('Phase 4F Responsive Layout: LandingPage & Navbar Contracts', () => {
  it('renders CategoryCard with accessible Link semantics, mobile landscape stacking, and responsive overlay', () => {
    assert.match(landingPageSrc, /const CategoryCard =[\s\S]*?<Link\s+to=\{destination\}/);
    assert.match(landingPageSrc, /aspect-\[16\/9\]\s+sm:aspect-square/);
    assert.match(landingPageSrc, /grid grid-cols-1 sm:grid-cols-3/);
    assert.match(landingPageSrc, /left-\[4px\] right-\[4px\]/);

    // Fixed desktop-only card and overlay widths must not be present
    assert.equal(landingPageSrc.includes('w-[357px]'), false);
    assert.equal(landingPageSrc.includes('h-[357px]'), false);
    assert.equal(landingPageSrc.includes('w-[349px]'), false);

    // Preserves all three category cards and destinations
    for (const category of ['Tableware', 'Bags & Pouches', 'Beddings']) {
      assert.ok(landingPageSrc.includes(`title="${category}"`));
      assert.ok(landingPageSrc.includes(`categoryParam="${category}"`));
    }
  });

  it('removes fixed mobile height blockers and global overflow-x masking on LandingPage', () => {
    assert.equal(landingPageSrc.includes('h-[569px]'), false);
    assert.equal(landingPageSrc.includes('h-[471px]'), false);
    assert.equal(landingPageSrc.includes('h-[100px]'), false);
    assert.equal(landingPageSrc.includes('min-h-[670px]'), false);
    assert.equal(landingPageSrc.includes('w-[370px]'), false);
    assert.match(landingPageSrc, /aspect-\[1051\/471\]/);
    assert.match(landingPageSrc, /w-full max-w-\[741px\] lg:w-\[741px\]/);
    assert.equal(
      /className="min-h-screen[^"]*overflow-x-hidden/.test(landingPageSrc),
      false
    );
  });

  it('uses lg breakpoint for full desktop Navbar and compact accessible account dropdown below lg', () => {
    assert.match(navbarSrc, /hidden lg:flex items-center gap-3/);
    assert.match(navbarSrc, /relative lg:hidden/);
    assert.equal(navbarSrc.includes('hidden md:flex'), false);

    // Compact dropdown routes & logout contract
    assert.match(navbarSrc, /to="\/profile"[\s\S]*?My Account/);
    assert.match(navbarSrc, /to="\/orders\/history"[\s\S]*?My Orders/);
    assert.match(navbarSrc, /onClick=\{handleLogout\}[\s\S]*?Log out/);
    assert.match(navbarSrc, /clearLocalSession\(\{ reason: 'signed_out' \}\)/);
    assert.match(navbarSrc, /resetSessionCart\(\)/);
    assert.match(navbarSrc, /window\.location\.href = '\/signin'/);

    // Accessibility & dismissal hooks
    assert.match(navbarSrc, /aria-expanded=\{isAccountMenuOpen\}/);
    assert.match(navbarSrc, /aria-haspopup="menu"/);
    assert.match(navbarSrc, /role="menu"/);
    assert.match(navbarSrc, /role="menuitem"/);
    assert.match(navbarSrc, /event\.key === 'Escape'/);
    assert.match(navbarSrc, /accountButtonRef\.current\?\.focus\(\)/);
    assert.match(navbarSrc, /matchMedia\('\(min-width: 1024px\)'\)/);
  });
});
