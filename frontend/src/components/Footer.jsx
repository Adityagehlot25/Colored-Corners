import { Link } from 'react-router-dom';

export default function Footer() {
  return (
    <footer className="w-full bg-[#FFF9EE] pt-14 px-3 sm:px-4 pb-3 sm:pb-4 mt-auto overflow-visible">
      {/* Inner enclosed brown card container with rounded corners on all four sides */}
      <div className="max-w-[1280px] mx-auto bg-[#3A332B] text-[#FFF9EE] rounded-[20px] relative overflow-visible pt-10 pb-8 px-6 sm:px-10 lg:px-14">

        {/* Center bleeding logo: Top vine & flower bleed into cream space above; COLOURED CORNERS base sits flush at bottom */}
        <div className="hidden md:block absolute left-1/2 -translate-x-1/2 bottom-0 z-20 pointer-events-none w-[260px] lg:w-[290px]">
          <img
            src="/Logo.svg"
            alt="Coloured Corners Brand Icon"
            className="w-full h-auto object-contain select-none"
          />
        </div>

        {/* Main Content Layout */}
        <div className="flex flex-col md:flex-row justify-between items-start gap-10 lg:gap-16 relative z-10">
          {/* Left Column: Link Groups + Social Icons pinned to bottom-left */}
          <div className="flex flex-col justify-between gap-8 md:max-w-[420px] w-full">
            {/* Nav Columns: Shop, Help, About */}
            <div className="flex flex-wrap sm:flex-nowrap gap-8 sm:gap-12 lg:gap-16 text-[14px] leading-[150%]">
              <div className="flex flex-col gap-3 min-w-[100px]">
                <h4 className="font-semibold text-[#E6D3B3] mb-1 tracking-wider uppercase text-[12px]">Shop</h4>
                <Link to="/dashboard?category=Tableware" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Tableware</Link>
                <Link to="/dashboard?category=Bags+%26+Pouches" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Bags &amp; Pouches</Link>
                <Link to="/dashboard?category=Beddings" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Beddings</Link>
              </div>

              <div className="flex flex-col gap-3 min-w-[120px]">
                <h4 className="font-semibold text-[#E6D3B3] mb-1 tracking-wider uppercase text-[12px]">Help</h4>
                <Link to="#" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Shipping &amp; Delivery</Link>
                <Link to="#" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Returns &amp; Exchange</Link>
                <Link to="#" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">FAQs</Link>
              </div>

              <div className="flex flex-col gap-3 min-w-[90px]">
                <h4 className="font-semibold text-[#E6D3B3] mb-1 tracking-wider uppercase text-[12px]">About</h4>
                <Link to="#" className="opacity-80 hover:opacity-100 hover:text-[#E6D3B3] transition-colors">Our Story</Link>
              </div>
            </div>

            {/* Social Icons matching Figma (Instagram, LinkedIn, WhatsApp) */}
            <div className="flex items-center gap-4 text-[#FFF9EE]/80 pt-2">
              <a href="https://instagram.com" target="_blank" rel="noopener noreferrer" aria-label="Instagram" className="hover:text-[#E6D3B3] transition-colors">
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z" />
                </svg>
              </a>
              <a href="https://linkedin.com" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn" className="hover:text-[#E6D3B3] transition-colors">
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.46 10.9v8.37H9.25V10.9H6.46M7.86 6.3a1.68 1.68 0 0 0-1.68 1.68c0 .93.75 1.69 1.68 1.69a1.69 1.69 0 0 0 1.69-1.69c0-.93-.76-1.68-1.69-1.68z" />
                </svg>
              </a>
              <a href="https://whatsapp.com" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp" className="hover:text-[#E6D3B3] transition-colors">
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.42a8.225 8.225 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.52 11.66c-.19-.09-1.1-.54-1.27-.6-.17-.06-.3-.09-.43.09-.13.19-.5.6-.61.73-.11.12-.23.14-.42.04-.19-.09-.79-.29-1.5-.93-.56-.49-.93-1.1-1.04-1.29-.11-.19-.01-.29.08-.38.08-.09.19-.23.28-.34.1-.12.13-.19.19-.32.06-.13.03-.24-.02-.34-.05-.09-.43-1.03-.59-1.42-.15-.37-.31-.32-.43-.32h-.37c-.13 0-.33.05-.51.24-.17.19-.67.66-.67 1.6 0 .95.69 1.86.79 2 .09.13 1.36 2.08 3.3 2.91.46.2.82.32 1.1.41.46.15.89.13 1.22.08.38-.06 1.1-.45 1.25-.89.16-.44.16-.82.11-.9-.05-.08-.18-.13-.37-.23z" />
                </svg>
              </a>
            </div>
          </div>

          {/* Right Column: Subscribe Form + "Say hi" Email */}
          <div className="flex flex-col gap-6 md:max-w-[340px] w-full">
            <div>
              <h4 className="font-semibold text-[#E6D3B3] mb-3 text-[14px] tracking-wide">Subscribe for latest Products</h4>
              <div className="flex flex-col gap-3 w-full">
                <input
                  type="email"
                  placeholder="Enter Mail"
                  className="w-full h-10 px-4 bg-white/10 rounded-lg border border-white/20 outline-none placeholder:text-white/40 text-[14px] focus:border-[#E6D3B3] transition-colors"
                />
                <button className="px-6 h-9 bg-[#FFF9EE] text-[#3A332B] text-[14px] font-medium rounded-lg hover:bg-[#E6D3B3] transition-colors w-fit">
                  Subscribe
                </button>
              </div>
            </div>

            <div>
              <p className="text-[13px] opacity-80 mb-0.5">Say hi</p>
              <a
                href="mailto:hello@colouredcorners.com"
                className="font-serif text-[20px] lg:text-[22px] hover:text-[#E6D3B3] transition-colors"
              >
                hello@colouredcorners.com
              </a>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
